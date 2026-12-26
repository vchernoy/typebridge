import { readFile } from 'node:fs/promises';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';
import { readStoredDocs } from './storage-helpers';

// #426: the old address (served by vchernoy/typebridge-redirect, copied here as a fixture) offers this
// browser's documents as a backup file, which typebridge.net/migrate.html restores. Both https origins are routed to the local preview;
// service workers are blocked so every request goes through the routes.
const OLD = 'https://typebridge.vchernoy.xyz';
const NEW = 'https://typebridge.net';
const PREVIEW = 'http://127.0.0.1:4173';

test.use({ serviceWorkers: 'block', storageState: { cookies: [], origins: [] } });

// Requests can outlive the last assertion (the document renderer is several megabytes), and closing the
// context rejects a pending route.fetch outside any test (#559). Pages, popups included, close first: a
// request made after the routes are gone would reach the real site. Then the running handlers finish.
test.afterEach(async ({ context }) => {
  await Promise.all(context.pages().map(page => page.close()));
  await context.unrouteAll({ behavior: 'wait' });
});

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
    // Firefox and WebKit pass the original Host header along; Vite preview refuses unknown hosts.
    const headers = { ...route.request().headers(), host: new URL(PREVIEW).host };
    const response = await route.fetch({ url: PREVIEW + url.pathname + url.search, headers });
    await route.fulfill({ response });
  };
  await context.route(`${OLD}/**`, toPreview(OLD));
  await context.route(`${NEW}/**`, toPreview(NEW));
  // The old address had dismissed the welcome; the new one starts fresh.
  await context.addInitScript(old => { if (location.origin === old) localStorage.setItem('typebridge.welcomeSeen.v1', '1'); }, OLD);
  return routes;
}

/** Documents, a received link and a setting on the old address, written by the real app. */
async function seedOldAddress(page: Page): Promise<string> {
  await page.goto(OLD + '/editor.html');
  await page.locator('#editor').fill('Первый документ со старого адреса');
  await expect(page.locator('#status')).toContainText('Saved locally');
  await page.evaluate(() => localStorage.setItem('typebridge.transliteration.enabled.v1', 'false'));
  const encoded = await encodeSharePayload({ title: 'Received fixture', text: 'Shared on the old address', format: 'plain', view: 'source', edit: false });
  if (!encoded.ok) throw new Error('Fixture refused');
  await page.goto(OLD + '/read.html#doc=' + encoded.payload);
  await expect(page.locator('#shared-memory-status')).toContainText('Remembered');
  return encoded.payload;
}

/** Rows of one IndexedDB store on the page's address. */
async function rows(page: Page, store: string): Promise<Record<string, unknown>[]> {
  return page.evaluate(store => new Promise<Record<string, unknown>[]>((resolve, reject) => {
    const open = indexedDB.open('typebridge');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction(store).objectStore(store).getAll();
      request.onsuccess = () => { db.close(); resolve(request.result as Record<string, unknown>[]); };
      request.onerror = () => reject(request.error);
    };
  }), store);
}

async function put(page: Page, store: string, values: Record<string, unknown>[]): Promise<void> {
  await page.evaluate(({ store, values }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('typebridge');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(store, 'readwrite');
      for (const value of values) tx.objectStore(store).put(value);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }), { store, values });
}

/** Saved numeric input values (what the reader writes) for the seeded document and received link. */
async function seedSavedInputs(page: Page): Promise<void> {
  const [doc] = await readStoredDocs(page);
  const [item] = await rows(page, 'sharedItems');
  await put(page, 'readerStates', [
    { id: 'editable:' + doc.id, version: 1, revision: 3, inputs: [['price', 42]] },
    { id: 'shared:' + String(item.id), version: 1, revision: 2, inputs: [['rate', 7.5]] },
  ]);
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

/** On the old page: download its backup and restore the file on typebridge.net. Returns the file. */
async function backUpAndRestore(page: Page): Promise<string> {
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download a backup' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^typebridge-backup-\d{4}-\d{2}-\d{2}\.json$/);
  await expect(page.locator('#typebridge-migration [role="status"]')).toContainText('Restore the file on typebridge.net/migrate.html');
  const backup = await download.path();
  await page.getByRole('link', { name: 'typebridge.net/migrate.html' }).click();
  await page.waitForURL(NEW + '/migrate.html');
  await page.getByLabel('Backup file').setInputFiles(backup);
  return backup;
}

async function openNewEditor(page: Page): Promise<void> {
  await page.goto(NEW + '/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
}

test('a backup brings documents, received links and settings to typebridge.net once', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  await seedSavedInputs(page);
  routes.oldServesApp = false;

  await page.goto(OLD + '/');
  await expect(page.getByRole('heading', { name: 'TypeBridge has moved to typebridge.net' })).toBeVisible();
  await expect(page.locator('#typebridge-migration')).toContainText('1 document and 1 received link');
  // The direct move is gone (#449); the backup is the main action.
  await expect(page.getByRole('button')).toHaveText(['Download a backup', 'Continue to typebridge.net']);
  await expect(page.getByRole('button', { name: 'Download a backup' })).toBeFocused();
  const backup = await backUpAndRestore(page);
  await expect(page.locator('#move-status')).toContainText('1 document added, 1 received link');
  await expect(page.locator('#move-open')).toBeVisible();

  await openNewEditor(page);
  const docs = await readStoredDocs(page);
  expect(docs.map(doc => doc.text)).toContain('Первый документ со старого адреса');
  expect(await sharedCount(page)).toBe(1);
  // Saved input values follow their document and received link to the new ids.
  const movedDoc = docs.find(doc => doc.text === 'Первый документ со старого адреса')!;
  const [movedItem] = await rows(page, 'sharedItems');
  const states = await rows(page, 'readerStates');
  expect(states).toContainEqual({ id: 'editable:' + movedDoc.id, version: 1, revision: 1, inputs: [['price', 42]] });
  expect(states).toContainEqual({ id: 'shared:' + String(movedItem.id), version: 1, revision: 1, inputs: [['rate', 7.5]] });
  expect(await page.evaluate(() => [localStorage.getItem('typebridge.transliteration.enabled.v1'), localStorage.getItem('typebridge.welcomeSeen.v1')])).toEqual(['false', '1']);

  // Restoring the same file again adds nothing twice.
  await page.goto(NEW + '/migrate.html');
  await page.locator('#move-file').setInputFiles(backup);
  await expect(page.locator('#move-status')).toContainText('0 documents added, 1 already here');
  await openNewEditor(page);
  expect((await readStoredDocs(page)).filter(doc => doc.text === 'Первый документ со старого адреса')).toHaveLength(1);
  expect(await sharedCount(page)).toBe(1);

  // A file that is not a backup is refused.
  await page.goto(NEW + '/migrate.html');
  await page.locator('#move-file').setInputFiles({ name: 'other.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"something-else"}') });
  await expect(page.locator('#move-status')).toContainText('This is not TypeBridge move data.');

  // Nothing was removed on the old address: it offers the backup again, and Continue forwards.
  await page.goto(OLD + '/editor.html?x=1#y');
  await expect(page.locator('#typebridge-migration')).toContainText('1 document and 1 received link');
  await page.getByRole('button', { name: 'Continue to typebridge.net' }).click();
  await page.waitForURL(NEW + '/editor.html?x=1#y');
});

test('the backup holds emergency backups and copies that differ only in saved input values', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  await page.goto(OLD + '/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  // A second calculator with the same source but other saved values.
  const [original] = await rows(page, 'documents');
  await put(page, 'documents', [{ ...original, id: 'clone-1' }]);
  await put(page, 'readerStates', [
    { id: 'editable:' + String(original.id), version: 1, revision: 1, inputs: [['price', 42]] },
    { id: 'editable:clone-1', version: 1, revision: 1, inputs: [['price', 43]] },
  ]);
  // Edits that reached only the emergency backup, for a document never saved to IndexedDB.
  await page.evaluate(() => localStorage.setItem('typebridge.recovery.v1.tab-x.lost-doc', JSON.stringify({
    token: 'tok-1', tab: 'tab-x', documentId: 'lost-doc', revision: 0, timestamp: 1_700_000_000_000, title: 'Lost', text: 'Только в резервной копии', format: 'plain',
  })));
  // And edits that reached only this tab's reload backup (it stays with the tab across the redirect).
  await page.evaluate(() => sessionStorage.setItem('typebridge.pendingDraft.v1::w1', JSON.stringify({
    id: 'pending-doc', revision: 0, updatedAt: 1_700_000_000_001, title: 'Pending', text: 'Только в резервной копии вкладки', format: 'plain',
  })));
  routes.oldServesApp = false;

  await page.goto(OLD + '/');
  await expect(page.locator('#typebridge-migration')).toContainText('4 documents');
  await backUpAndRestore(page);
  await expect(page.locator('#move-status')).toContainText('4 documents added');
  await openNewEditor(page);
  const docs = await readStoredDocs(page);
  expect(docs.find(doc => doc.title === 'Lost (recovered)')?.text).toBe('Только в резервной копии');
  expect(docs.find(doc => doc.title === 'Pending (recovered)')?.text).toBe('Только в резервной копии вкладки');
  const copies = docs.filter(doc => doc.text === 'Первый документ со старого адреса').map(doc => 'editable:' + doc.id);
  expect(copies).toHaveLength(2);
  const values = (await rows(page, 'readerStates')).filter(row => copies.includes(String(row.id))).map(row => row.inputs);
  expect(values).toEqual(expect.arrayContaining([[['price', 42]], [['price', 43]]]));
});

test('a private copy stays separate, and a received link with other values here is reported', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  const payload = await seedOldAddress(page);
  await seedSavedInputs(page); // The received link has rate = 7.5 here.
  await page.goto(OLD + '/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const [original] = await rows(page, 'documents');
  await put(page, 'documents', [{ ...original, id: 'private-1', private: true }]);
  // typebridge.net already has the same received link with rate = 1.
  await page.goto(NEW + '/read.html#doc=' + payload);
  await expect(page.locator('#shared-memory-status')).toContainText('Remembered');
  const [here] = await rows(page, 'sharedItems');
  await put(page, 'readerStates', [{ id: 'shared:' + String(here.id), version: 1, revision: 4, inputs: [['rate', 1]] }]);
  routes.oldServesApp = false;

  await page.goto(OLD + '/');
  await backUpAndRestore(page);
  await expect(page.locator('#move-status')).toContainText('2 documents added');
  await expect(page.locator('#move-status')).toContainText('1 received link keeps the input values already saved here');
  await openNewEditor(page);
  const moved = (await rows(page, 'documents')).filter(doc => doc.text === 'Первый документ со старого адреса');
  expect(moved.map(doc => doc.private === true).sort()).toEqual([false, true]);
  expect(await rows(page, 'readerStates')).toContainEqual({ id: 'shared:' + String(here.id), version: 1, revision: 4, inputs: [['rate', 1]] });
});

test('a document here is compared by its latest edits, and a saved reset comes along', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  await page.goto(OLD + '/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const [original] = await rows(page, 'documents');
  const [item] = await rows(page, 'sharedItems');
  // The reader's "reset to the link's values": an empty saved snapshot.
  await put(page, 'readerStates', [{ id: 'shared:' + String(item.id), version: 1, revision: 2, inputs: [] }]);
  // typebridge.net has the same stored row, but a change-log tail has edited it since.
  await page.goto(NEW + '/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await put(page, 'documents', [{ ...original, id: 'here-1', upTo: 0 }]);
  await put(page, 'changes', [{ documentId: 'here-1', seq: 1, run: 'run-1', field: 'text', value: 'Изменено здесь', previous: original.text }]);
  routes.oldServesApp = false;

  await page.goto(OLD + '/');
  await backUpAndRestore(page);
  await expect(page.locator('#move-status')).toContainText('1 document added');
  await openNewEditor(page);
  const [movedItem] = await rows(page, 'sharedItems');
  expect(await rows(page, 'readerStates')).toContainEqual({ id: 'shared:' + String(movedItem.id), version: 1, revision: 1, inputs: [] });
});

test('a restore that cannot save everything says so, and the file can be chosen again', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  // typebridge.net's received-link library is already full.
  await page.goto(NEW + '/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await put(page, 'sharedItems', Array.from({ length: 100 }, (_, i) => ({ id: 'filler-' + i, payload: 'x' })));
  routes.oldServesApp = false;

  await page.goto(OLD + '/');
  const backup = await backUpAndRestore(page);
  await expect(page.locator('#move-status')).toContainText('1 could not be saved here');
  await expect(page.locator('#move-status')).toContainText('your backup file still has everything');
  await expect(page.locator('#move-file')).toHaveValue('');
  await page.locator('#move-file').setInputFiles(backup);
  await expect(page.locator('#move-status')).toContainText('0 documents added, 1 already here. 1 could not be saved here');
});

test('a privacy choice that cannot be saved here keeps received links out', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  await page.evaluate(() => localStorage.setItem('typebridge.rememberShared.v1', 'off'));
  // typebridge.net's localStorage refuses that one write (as when it is full).
  await context.addInitScript(site => {
    if (location.origin !== site) return;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'typebridge.rememberShared.v1') throw new DOMException('full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  }, NEW);
  routes.oldServesApp = false;

  await page.goto(OLD + '/');
  await backUpAndRestore(page);
  await expect(page.locator('#move-status')).toContainText('2 could not be saved here');
  await openNewEditor(page);
  expect(await sharedCount(page)).toBe(0);
});

test('a document whose saved values cannot be written is not left behind half-restored', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  await seedSavedInputs(page);
  // typebridge.net cannot write reader-state rows (as when storage is full).
  await context.addInitScript(site => {
    if (location.origin !== site) return;
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args: Parameters<IDBObjectStore['add']>) {
      if (this.name === 'readerStates') throw new DOMException('full', 'QuotaExceededError');
      return add.apply(this, args);
    };
  }, NEW);
  routes.oldServesApp = false;

  await page.goto(OLD + '/');
  await backUpAndRestore(page);
  await expect(page.locator('#move-status')).toContainText('0 documents added');
  await expect(page.locator('#move-status')).toContainText('could not be saved here');
  await openNewEditor(page);
  expect((await readStoredDocs(page)).map(doc => doc.text)).not.toContain('Первый документ со старого адреса');
});

for (const backup of ['emergency journal', 'reload backup'] as const) {
  test(`with no database on the old address, a lone ${backup} is still backed up`, async ({ page, context }) => {
    const routes = await routeOrigins(context);
    routes.oldServesApp = false;
    // A first save that failed: no IndexedDB database at all, only the browser backup.
    await context.addInitScript(({ old, backup }) => {
      if (location.origin !== old) return;
      if (backup === 'emergency journal') {
        localStorage.setItem('typebridge.recovery.v1.tab-y.first-doc', JSON.stringify({
          token: 'tok-2', tab: 'tab-y', documentId: 'first-doc', revision: 0, timestamp: 1_700_000_000_000, title: 'First', text: 'Первое сохранение не удалось', format: 'plain',
        }));
      } else {
        sessionStorage.setItem('typebridge.pendingDraft.v1', JSON.stringify({ id: 'first-doc', revision: 0, updatedAt: 1_700_000_000_000, title: 'First', text: 'Первое сохранение не удалось', format: 'plain' }));
      }
    }, { old: OLD, backup });

    await page.goto(OLD + '/');
    expect(await page.evaluate(async () => (await indexedDB.databases()).some(db => db.name === 'typebridge'))).toBe(false);
    await expect(page.locator('#typebridge-migration')).toContainText('1 document');
    await backUpAndRestore(page);
    await expect(page.locator('#move-status')).toContainText('1 document added');
    await openNewEditor(page);
    expect((await readStoredDocs(page)).find(doc => doc.title === 'First (recovered)')?.text).toBe('Первое сохранение не удалось');
  });
}

test('when the old database cannot be opened, the page says so instead of forwarding', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  await page.evaluate(() => localStorage.setItem('typebridge.recovery.v1.tab-z.other-doc', JSON.stringify({
    token: 'tok-3', tab: 'tab-z', documentId: 'other-doc', revision: 0, timestamp: 1_700_000_000_000, title: 'Journal', text: 'Только в журнале', format: 'plain',
  })));
  // Another old editor tab blocks the database, so opening it fails on the redirect page.
  await context.addInitScript(old => {
    if (location.origin !== old) return;
    IDBFactory.prototype.open = function () { throw new DOMException('blocked', 'InvalidStateError'); };
  }, OLD);
  routes.oldServesApp = false;

  await page.goto(OLD + '/');
  const area = page.locator('#typebridge-migration');
  await expect(area).toContainText('could not be read just now');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await page.waitForTimeout(500);
  expect(page.url()).toBe(OLD + '/');
  // What could be read (the journal) can still be backed up.
  await expect(page.getByRole('button')).toHaveText(['Download a backup', 'Try again', 'Continue to typebridge.net']);
  await backUpAndRestore(page);
  await expect(page.locator('#move-status')).toContainText('1 document added');
});

test('when nothing at all could be read, there is no empty backup to download', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  await context.addInitScript(old => {
    if (location.origin !== old) return;
    IDBFactory.prototype.open = function () { throw new DOMException('blocked', 'InvalidStateError'); };
  }, OLD);
  routes.oldServesApp = false;

  await page.goto(OLD + '/');
  await expect(page.locator('#typebridge-migration')).toContainText('could not be read just now');
  await expect(page.getByRole('button')).toHaveText(['Try again', 'Continue to typebridge.net']);
  await expect(page.getByRole('button', { name: 'Try again' })).toBeFocused();
});

test('links forward at once, and an empty old address just forwards', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  routes.oldServesApp = false;
  await page.goto(OLD + '/read.html#doc=abc');
  await page.waitForURL(NEW + '/read.html#doc=abc');
  await page.goto(OLD + '/');
  await page.waitForURL(NEW + '/');
});

test('a browser that already moved forwards straight away', async ({ page, context }) => {
  const routes = await routeOrigins(context);
  await seedOldAddress(page);
  await page.evaluate(() => localStorage.setItem('typebridge.movedTo.v1', '2026-12-03T00:00:00.000Z'));
  routes.oldServesApp = false;
  await page.goto(OLD + '/editor.html?x=1#y');
  await page.waitForURL(NEW + '/editor.html?x=1#y');
});

test('migrate.html takes no data from another page, the old address included', async ({ page, context }) => {
  await routeOrigins(context);
  await page.goto(OLD + '/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const popupPromise = page.waitForEvent('popup');
  await page.evaluate(site => {
    const w = window as unknown as { receiver: Window | null; replies: unknown[] };
    w.replies = [];
    window.addEventListener('message', event => { if (event.origin === site) w.replies.push(event.data); });
    w.receiver = window.open(site + '/migrate.html');
  }, NEW);
  const popup = await popupPromise;
  await popup.waitForLoadState();
  // Registered after the page's own code, so when this one has the message any other listener had it too.
  await popup.evaluate(() => window.addEventListener('message', () => { document.documentElement.dataset.delivered = 'yes'; }));
  await page.evaluate(site => (window as unknown as { receiver: Window }).receiver.postMessage({
    type: 'typebridge-move-data',
    data: { format: 'typebridge-move', version: 1, documents: [{ title: 'Injected', text: 'Should not land', format: 'plain', private: false, updatedAt: 1 }], shared: [], settings: {} },
  }, site), NEW);
  await expect(popup.locator('html')).toHaveAttribute('data-delivered', 'yes');
  await expect(popup.locator('#move-status')).toBeEmpty();
  expect(await page.evaluate(() => (window as unknown as { replies: unknown[] }).replies)).toEqual([]);
  await openNewEditor(popup);
  expect((await readStoredDocs(popup)).map(doc => doc.text)).not.toContain('Should not land');
});
