import { readFile } from 'node:fs/promises';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';
import { readStoredDocs } from './storage-helpers';

// #426: the old address (served by vchernoy/typebridge-redirect, copied here as a fixture) moves
// this browser's documents to typebridge.net. Both https origins are routed to the local preview;
// service workers are blocked so every request goes through the routes.
const OLD = 'https://typebridge.vchernoy.xyz';
const NEW = 'https://typebridge.net';
const PREVIEW = 'http://127.0.0.1:4173';

test.use({ serviceWorkers: 'block', storageState: { cookies: [], origins: [] } });

type Routes = { oldServesApp: boolean };

async function routeOrigins(context: BrowserContext): Promise<Routes> {
  const routes: Routes = { oldServesApp: true };
  const redirectPage = await readFile(new URL('./fixtures/old-domain-redirect.html', import.meta.url), 'utf8');
  const toPreview = (origin: string) => async (route: import('@playwright/test').Route) => {
    const url = new URL(route.request().url());
    if (origin === OLD && !routes.oldServesApp) {
      await route.fulfill({ contentType: 'text/html', body: redirectPage });
      return;
    }
    const response = await route.fetch({ url: PREVIEW + url.pathname + url.search });
    await route.fulfill({ response });
  };
  await context.route(`${OLD}/**`, toPreview(OLD));
  await context.route(`${NEW}/**`, toPreview(NEW));
  // The old address had dismissed the welcome; the new one starts fresh.
  await context.addInitScript(old => { if (location.origin === old) localStorage.setItem('typebridge.welcomeSeen.v1', '1'); }, OLD);
  return routes;
}

/** Documents, a received link and a setting on the old address, written by the real app. */
async function seedOldAddress(page: Page): Promise<void> {
  await page.goto(OLD + '/editor.html');
  await page.locator('#editor').fill('Первый документ со старого адреса');
  await expect(page.locator('#status')).toContainText('Saved locally');
  await page.evaluate(() => localStorage.setItem('typebridge.transliteration.enabled.v1', 'false'));
  const encoded = await encodeSharePayload({ title: 'Received fixture', text: 'Shared on the old address', format: 'plain', view: 'source', edit: false });
  if (!encoded.ok) throw new Error('Fixture refused');
  await page.goto(OLD + '/read.html#doc=' + encoded.payload);
  await expect(page.locator('#shared-memory-status')).toContainText('Remembered');
}

async function sharedCount(page: Page): Promise<number> {
  return page.evaluate(() => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open('typebridge');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction('sharedItems').objectStore('sharedItems').count();
      request.onsuccess = () => { db.close(); resolve(request.result); };
      request.onerror = () => reject(request.error);
    };
  }));
}

test('moves documents, received links and settings to typebridge.net once, then forwards', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  routes.oldServesApp = false;

  await page.goto(OLD + '/');
  await expect(page.getByRole('heading', { name: 'TypeBridge has moved to typebridge.net' })).toBeVisible();
  await expect(page.locator('#typebridge-migration')).toContainText('1 document and 1 received link');
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Move to typebridge.net' }).click();
  const popup = await popupPromise;
  await expect(popup.locator('#move-status')).toContainText('1 document added, 1 received link');
  await expect(page.locator('#typebridge-migration [role="status"]')).toContainText('1 document moved');
  await page.waitForURL(NEW + '/');

  await popup.goto(NEW + '/editor.html');
  await expect(popup.locator('#editor')).toBeEnabled();
  const docs = await readStoredDocs(popup);
  expect(docs.map(doc => doc.text)).toContain('Первый документ со старого адреса');
  expect(await sharedCount(popup)).toBe(1);
  expect(await popup.evaluate(() => [localStorage.getItem('typebridge.transliteration.enabled.v1'), localStorage.getItem('typebridge.welcomeSeen.v1')])).toEqual(['false', '1']);

  // The old address remembers the move and forwards straight away from now on.
  await page.goto(OLD + '/editor.html?x=1#y');
  await page.waitForURL(NEW + '/editor.html?x=1#y');

  // Moving again (say, from another tab before the mark) adds nothing twice.
  routes.oldServesApp = true;
  await page.goto(OLD + '/editor.html');
  await page.evaluate(() => localStorage.removeItem('typebridge.movedTo.v1'));
  routes.oldServesApp = false;
  await page.goto(OLD + '/');
  const againPromise = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Move to typebridge.net' }).click();
  const again = await againPromise;
  await expect(again.locator('#move-status')).toContainText('0 documents added, 1 already here');
  await again.goto(NEW + '/editor.html');
  await expect(again.locator('#editor')).toBeEnabled();
  expect((await readStoredDocs(again)).filter(doc => doc.text === 'Первый документ со старого адреса')).toHaveLength(1);
  expect(await sharedCount(again)).toBe(1);
});

test('links forward at once, and an empty old address just forwards', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  routes.oldServesApp = false;
  await page.goto(OLD + '/read.html#doc=abc');
  await page.waitForURL(NEW + '/read.html#doc=abc');
  await page.goto(OLD + '/');
  await page.waitForURL(NEW + '/');
});

test('migrate.html ignores data from any page but the old address', async ({ page, context }) => {
  await routeOrigins(context);
  await context.route('https://elsewhere.example/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>x</title>' }));
  await page.goto('https://elsewhere.example/');
  const popupPromise = page.waitForEvent('popup');
  await page.evaluate(site => { (window as unknown as { receiver: Window | null }).receiver = window.open(site + '/migrate.html'); }, NEW);
  const popup = await popupPromise;
  await expect(popup.locator('#move-status')).toContainText('Waiting for the old address');
  await page.evaluate(site => (window as unknown as { receiver: Window }).receiver.postMessage({
    type: 'typebridge-move-data',
    data: { format: 'typebridge-move', version: 1, documents: [{ title: 'Injected', text: 'Should not land', format: 'plain', private: false, updatedAt: 1 }], shared: [], settings: {} },
  }, site), NEW);
  await popup.waitForTimeout(500);
  await expect(popup.locator('#move-status')).toContainText('Waiting for the old address');
  await popup.goto(NEW + '/editor.html');
  await expect(popup.locator('#editor')).toBeEnabled();
  expect((await readStoredDocs(popup)).map(doc => doc.text)).not.toContain('Should not land');
});

test('a downloaded backup restores on typebridge.net/migrate.html', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  routes.oldServesApp = false;
  await page.goto(OLD + '/');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download a backup' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^typebridge-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const backup = await download.path();

  await page.goto(NEW + '/migrate.html');
  await page.locator('#move-file').setInputFiles(backup);
  await expect(page.locator('#move-status')).toContainText('1 document added, 1 received link');
  await expect(page.locator('#move-open')).toBeVisible();
  await page.goto(NEW + '/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  expect((await readStoredDocs(page)).map(doc => doc.text)).toContain('Первый документ со старого адреса');

  await page.goto(NEW + '/migrate.html');
  await page.locator('#move-file').setInputFiles({ name: 'other.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"something-else"}') });
  await expect(page.locator('#move-status')).toContainText('This is not TypeBridge move data.');
});
