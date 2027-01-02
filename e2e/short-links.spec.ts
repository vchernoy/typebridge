import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { closeDocuments, documentAction, fillHostEditor, openDocuments, setAutosave, setPrivateSession } from './settings-helpers';
import { handle, parseConfig, sha256Hex, type Deps } from '../server/src/api';
import { MemoryStore } from '../server/src/store';

// Short links (#425): the dialog uploads an encrypted copy; /s/#<id>.<key> opens it. The real API
// handler answers the test API host, so the browser talks to the same code that is deployed.
const API_HOST = 'https://api.typebridge.test';
const OWNER_KEY = 'owner-key-for-e2e-only';
const DAY = 86_400_000;
// Like the other specs that route network calls, run without the offline service worker, whose
// fetch handler sits between the page and context.route.
test.use({ serviceWorkers: 'block' });

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Share link', exact: true });

async function serveApi(context: BrowserContext) {
  const store = new MemoryStore();
  let now = Date.now();
  const deps: Deps = {
    store,
    config: parseConfig({ ALLOWED_ORIGIN: 'http://127.0.0.1:4173', OWNER_KEY_SHA256: await sha256Hex(OWNER_KEY) }),
    now: () => now,
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
  };
  const seen: { method: string; url: string; body: Buffer | null; headers: Record<string, string> }[] = [];
  await context.route(`${API_HOST}/**`, async (route) => {
    const request = route.request();
    const body = request.postDataBuffer();
    seen.push({ method: request.method(), url: request.url(), body, headers: await request.allHeaders() });
    // Some engines omit Origin on intercepted requests; a real browser always sends it cross-origin.
    // Engines differ here: drop HTTP/2 pseudo-headers, which Request rejects.
    const headers = Object.fromEntries(Object.entries(await request.allHeaders()).filter(([name]) => !name.startsWith(':')));
    headers.origin = 'http://127.0.0.1:4173';
    let response: Response;
    try {
      response = await handle(new Request(request.url(), {
        method: request.method(),
        headers,
        body: body && request.method() !== 'GET' && request.method() !== 'OPTIONS' ? new Uint8Array(body) : undefined,
      }), deps);
    } catch (error) {
      // Surface harness problems in the test log instead of as a generic network failure.
      console.error(`short-link test API failed for ${request.method()} ${request.url()}:`, error);
      throw error;
    }
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  return { store, config: deps.config, seen, advance: (ms: number) => (now += ms) };
}

async function openShare(page: Page, text: string): Promise<void> {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await page.locator('#draft-title').fill('Короткая ссылка');
  await field.fill(text);
  await page.locator('#share-open').click();
  await expect(dialog(page).getByRole('button', { name: 'Copy link' })).toBeEnabled();
}

/** Short links saved in this browser (the list behind Documents → Shared by me). */
const savedLinks = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('typebridge.shortLinks.v1') ?? '[]') as unknown[]).length);

/** Opens Settings → Short links in the standalone editor (#481). */
async function openShortLinkSettings(page: Page): Promise<void> {
  await page.locator('#settings-open').click();
  await expect(page.locator('#settings-short-links')).toBeVisible();
}

/** Opens Documents → Shared by me in the standalone editor (#568). */
async function openSharedByMe(page: Page): Promise<void> {
  await openDocuments(page);
  const section = page.locator('#shared-by-me');
  if (!(await section.evaluate((element: HTMLDetailsElement) => element.open))) await section.locator('summary').click();
  await expect(page.locator('#shared-by-me-status')).toBeAttached();
}

async function makeShortLink(page: Page, expiry?: string): Promise<string> {
  await page.locator('#share-short-toggle').click();
  if (expiry) await page.locator('#share-short-expiry').selectOption(expiry);
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready');
  return page.locator('#share-short-url').inputValue();
}

test('a short link uploads only ciphertext and opens on another page', async ({ page, context }) => {
  const api = await serveApi(context);
  await openShare(page, 'Привет из короткой ссылки');
  // Opening the dialog sends nothing; only the explicit action does.
  expect(api.seen).toEqual([]);
  // One link, two kinds (#481): the full link is the default and says nothing is uploaded; choosing
  // Short link swaps the privacy text and the panel, still without sending anything.
  await expect(page.locator('#share-kind-full')).toBeChecked();
  await expect(page.locator('#share-privacy')).toContainText('nothing is uploaded');
  await expect(page.locator('#share-short-create')).toBeHidden();
  await dialog(page).getByLabel('Short link', { exact: true }).check();
  await expect(page.locator('#share-privacy')).toContainText('Uploads an encrypted copy of this document');
  await expect(page.locator('#share-privacy')).toContainText('until it expires or you delete it');
  await expect(page.locator('#share-privacy')).toContainText('Opening needs the internet');
  await expect(page.locator('#share-url')).toBeHidden();
  expect(api.seen).toEqual([]);
  const link = await makeShortLink(page);
  // Create and copy: the link is copied, or selected with an explanation where the clipboard is refused.
  await expect(page.locator('#share-short-status')).toContainText(/Copied\.|Copy unavailable: the link is selected/);
  await dialog(page).getByLabel('Full link', { exact: true }).check();
  await expect(page.locator('#share-url')).toBeVisible();
  await expect(page.locator('#share-privacy')).toContainText('nothing is uploaded');
  await dialog(page).getByLabel('Short link', { exact: true }).check();
  expect(link).toMatch(/^http:\/\/127\.0\.0\.1:4173\/s\/#[0-9A-Za-z]{10}\.[A-Za-z0-9_-]{22}$/);
  await expect(page.locator('#share-short-status')).toContainText('Expires');

  const key = link.split('.').pop()!;
  expect(api.seen.map((request) => request.method)).toEqual(['POST']);
  expect(api.seen[0].url).toBe(`${API_HOST}/api/v1/s?expires=3`);
  expect(JSON.stringify(api.seen[0].headers)).not.toContain(key);
  expect(api.seen[0].body!.toString('latin1')).not.toContain('Привет');
  expect(api.store.rows.size).toBe(1);

  const reader = await context.newPage();
  await reader.goto(link);
  await expect(reader).toHaveURL(/\/read\.html#doc=3\./);
  await expect(reader.locator('#read-title')).toHaveText('Короткая ссылка');
  await expect(reader.locator('#read-text')).toContainText('Привет из короткой ссылки');
  const get = api.seen.find((request) => request.method === 'GET')!;
  expect(get.url).not.toContain(key);
});

test('on a phone the short link gets its own row and can be read whole (#481)', async ({ page, context }) => {
  await serveApi(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await openShare(page, 'text');
  await dialog(page).getByLabel('Short link', { exact: true }).check();
  await expect(dialog(page).locator('#share-short-create')).toBeInViewport({ ratio: 1 });
  await makeShortLink(page);
  const field = dialog(page).locator('#share-short-url');
  const box = await field.boundingBox();
  const row = await dialog(page).locator('.share-short-row').boundingBox();
  expect(box!.width).toBeGreaterThan(row!.width - 2);
  const copy = await dialog(page).getByRole('button', { name: 'Copy short link' }).boundingBox();
  expect(copy!.y).toBeGreaterThanOrEqual(box!.y + box!.height);
  expect(await dialog(page).evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
});

test('an upload that finishes after switching back to Full link leaves the clipboard alone (#482)', async ({ page, context }) => {
  await serveApi(context);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await context.route(`${API_HOST}/api/v1/s?**`, async (route) => { await held; await route.fallback(); });
  await page.addInitScript(() => {
    const writes: string[] = [];
    Object.defineProperty(window, 'clipboardWrites', { value: writes });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { writes.push(text); } } });
  });
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toHaveText('Uploading encrypted copy…');
  await dialog(page).getByLabel('Full link', { exact: true }).check();
  await dialog(page).getByRole('button', { name: 'Copy link' }).click();
  await expect(dialog(page).locator('.share-full-panel .share-status')).toHaveText('Link copied.');
  const full = await page.locator('#share-url').inputValue();
  release();
  await expect.poll(() => savedLinks(page)).toBe(1);
  // The finished short link is kept for later, but the full link stays on the clipboard.
  expect(await page.evaluate(() => (window as unknown as { clipboardWrites: string[] }).clipboardWrites)).toEqual([full]);
  await dialog(page).getByLabel('Short link', { exact: true }).check();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready');
});

test('embed copy feedback stays visible while Short link is chosen (#482)', async ({ page, context }) => {
  await serveApi(context);
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } }));
  await openShare(page, 'text');
  await dialog(page).getByLabel('Short link', { exact: true }).check();
  await dialog(page).locator('#share-embed-toggle').click();
  await dialog(page).getByRole('button', { name: 'Copy embed code' }).click();
  await expect(dialog(page).locator('.share-embed-status')).toBeVisible();
  await expect(dialog(page).locator('.share-embed-status')).toHaveText('Embed code copied.');
});

test('expired, deleted and damaged short links explain themselves', async ({ page, context }) => {
  const api = await serveApi(context);
  await openShare(page, 'text');
  const kept = await makeShortLink(page, '1');
  const reader = await context.newPage();

  const id = new URL(kept).hash.slice(1, 11);
  await reader.goto(`/s/#${id}.${'A'.repeat(22)}`);
  await expect(reader.locator('#short-message')).toContainText('could not be decrypted');
  await reader.goto('/s/#nonsense');
  await expect(reader.locator('#short-message')).toContainText('incomplete or damaged');

  api.advance(DAY);
  await reader.goto('about:blank');
  await reader.goto(kept);
  await expect(reader.locator('#short-message')).toContainText('has expired');

  // Delete from the dialog: the link stops opening.
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready');
  const deleted = await page.locator('#share-short-url').inputValue();
  await page.locator('#share-short-delete').click();
  await expect(page.locator('#share-short-status')).toHaveText('Short link deleted. It no longer opens.');
  await reader.goto('about:blank');
  await reader.goto(deleted);
  await expect(reader.locator('#short-message')).toContainText('does not exist');
});

test('Never appears only with an owner key, and changing options voids a made link', async ({ page, context }) => {
  const api = await serveApi(context);
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await expect(page.locator('#share-short-expiry option')).toHaveText(['1 day', '3 days', '7 days']);
  await expect(dialog(page).locator('.share-short-manage')).toContainText('Documents → Shared by me');
  // The owner key lives in Settings → Short links, not in the Share dialog (#481).
  await expect(dialog(page).getByText('Owner key')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await openShortLinkSettings(page);
  await page.locator('#settings-owner-key-toggle').click();
  await page.locator('#settings-owner-key').fill(OWNER_KEY);
  await page.locator('#settings-owner-key-save').click();
  await expect(page.locator('#settings-short-links-status')).toHaveText('Owner key saved in this browser.');
  await page.locator('#settings-close').click();
  await page.locator('#share-open').click();
  await page.locator('#share-short-toggle').click();
  await expect(page.locator('#share-short-expiry option')).toHaveText(['1 day', '3 days', '7 days', 'Never']);
  await page.locator('#share-short-expiry').selectOption('never');
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Never expires.');
  expect([...api.store.rows.values()][0].meta.expiresAt).toBeNull();
  expect(api.seen[0].headers.authorization).toBe(`Bearer ${OWNER_KEY}`);
  expect(await page.evaluate(() => localStorage.getItem('typebridge.shortLinkOwnerKey.v1'))).toBe(OWNER_KEY);

  // A reader option changes the long link, so the short link made from the old one is withdrawn,
  // but it stays deletable from Documents → Shared by me.
  const made = [...api.store.rows.keys()][0];
  await dialog(page).locator('#share-options-toggle').click();
  await dialog(page).locator('#share-edit').uncheck();
  await expect(page.locator('#share-short-url')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await openSharedByMe(page);
  const item = page.locator('#shared-by-me-list li');
  await expect(item).toContainText(`/s/#${made}`);
  await expect(item).toContainText('Never expires.');
  // A link made without a preview says nothing about one (#622).
  await expect(item).not.toContainText('public preview');
  await expect(item.getByRole('button')).toHaveText(['Copy', 'Delete']);
  await page.getByRole('button', { name: `Delete short link ${made}` }).click();
  await expect(page.locator('#shared-by-me-status')).toHaveText('Short link deleted. It no longer opens.');
  expect(api.store.rows.size).toBe(0);
  await expect(page.locator('#shared-by-me-list')).toBeHidden();
  await expect(page.locator('#shared-by-me-empty')).toBeVisible();
  await expect(page.locator('#shared-by-me > summary')).toBeFocused();
  await closeDocuments(page);
  await openShortLinkSettings(page);
  // Clearing the key removes Never again.
  await page.locator('#settings-owner-key').fill('');
  await page.locator('#settings-owner-key-save').click();
  await expect(page.locator('#settings-short-links-status')).toHaveText('Owner key removed from this browser.');
});

test('the Share dialog still opens when the browser refuses site storage', async ({ page, context }) => {
  await serveApi(context);
  await openShare(page, 'text');
  await page.keyboard.press('Escape');
  await page.evaluate(() => Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } }));
  await page.locator('#share-open').click();
  await expect(dialog(page).getByRole('button', { name: 'Copy link' })).toBeEnabled();
  await page.locator('#share-short-toggle').click();
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('can be deleted only while this dialog is open');
  await page.locator('#share-short-delete').click();
  await expect(page.locator('#share-short-status')).toHaveText('Short link deleted. It no longer opens.');
});

test('an upload that finishes after an option change stays deletable', async ({ page, context }) => {
  const api = await serveApi(context);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await context.route(`${API_HOST}/api/v1/s?**`, async (route) => { await held; await route.fallback(); });
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toHaveText('Uploading encrypted copy…');
  await dialog(page).locator('#share-options-toggle').click();
  await dialog(page).locator('#share-edit').uncheck();
  release();
  await expect.poll(() => savedLinks(page)).toBe(1);
  await expect(page.locator('#share-short-url')).toBeHidden();
  expect(api.store.rows.size).toBe(1);
});

test('an upload that finishes after Close is deleted when it cannot be kept', async ({ page, context }) => {
  const api = await serveApi(context);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await context.route(`${API_HOST}/api/v1/s?**`, async (route) => { await held; await route.fallback(); });
  await openShare(page, 'text');
  // The made-links list cannot be saved, so the delete token would live only in the closed dialog.
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'typebridge.shortLinks.v1') throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    };
  });
  await page.locator('#share-short-toggle').click();
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toHaveText('Uploading encrypted copy…');
  await dialog(page).getByRole('button', { name: 'Close' }).click();
  await expect(dialog(page)).toBeHidden();
  release();
  await expect.poll(() => api.seen.some((request) => request.method === 'DELETE')).toBe(true);
  await expect.poll(() => api.store.rows.size).toBe(0);
});

test('the /s/ page acts only on the link currently in the address bar', async ({ page, context }) => {
  await serveApi(context);
  await openShare(page, 'первый документ');
  const first = await makeShortLink(page);
  await page.locator('#share-short-create').click();
  await expect.poll(() => savedLinks(page)).toBe(2);
  const reader = await context.newPage();
  // Hold the first download until the second link has been opened in the same tab.
  const firstId = new URL(first).hash.slice(1, 11);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await context.route(`${API_HOST}/api/v1/s/${firstId}`, async (route) => { await held; await route.fallback(); });
  await reader.goto(first, { waitUntil: 'commit' });
  await reader.evaluate(() => { location.hash = '#nonsense'; });
  await expect(reader.locator('#short-message')).toContainText('incomplete or damaged');
  release();
  await reader.waitForTimeout(500);
  await expect(reader).toHaveURL(/\/s\/#nonsense$/);
  await expect(reader.locator('#short-message')).toContainText('incomplete or damaged');
});

test('a wrong owner key is reported, not silently ignored', async ({ page, context }) => {
  await serveApi(context);
  await page.addInitScript(() => localStorage.setItem('typebridge.shortLinkOwnerKey.v1', 'wrong'));
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('owner key was not accepted');
});

test('a used-up daily total is reported, and the full link still works', async ({ page, context }) => {
  const api = await serveApi(context);
  api.config.anonymousPerDay.links = 0;
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toHaveText('Short links are busy today. Use a full link instead.');
  expect(api.store.rows.size).toBe(0);
  await dialog(page).getByLabel('Full link', { exact: true }).check();
  await expect(dialog(page).getByRole('button', { name: 'Copy link' })).toBeEnabled();
  await expect(page.locator('#share-url')).toHaveValue(/#doc=3\./);
});

test('another editor window lists a short link made in this one (#481, #568)', async ({ page, context }) => {
  await serveApi(context);
  await page.goto('/');
  const editor = page.frameLocator('.host-window[data-window-id="main"] iframe');
  await expect(editor.locator('#editor')).toBeEnabled();
  await fillHostEditor(editor, 'from a window');
  await page.getByRole('button', { name: 'New window', exact: true }).click();
  const second = page.frameLocator('.host-window[data-window-id="w2"] iframe');
  await expect(second.locator('#editor')).toBeEnabled();
  await page.getByRole('button', { name: 'Tile side by side' }).click();
  await second.locator('#doc-menu-open').click();
  await second.locator('#shared-by-me > summary').click();
  await expect(second.locator('#shared-by-me-empty')).toBeVisible();
  await editor.locator('#share-open').click();
  await editor.locator('#share-short-toggle').click();
  await editor.locator('#share-short-create').click();
  await expect(editor.locator('#share-short-status')).toContainText('Short link ready');
  const id = new URL(await editor.locator('#share-short-url').inputValue()).hash.slice(1, 11);
  await expect(second.locator('#shared-by-me-list li')).toContainText(`/s/#${id}`);
});

test('re-sharing a page opened from a short link offers that same link first', async ({ page, context }) => {
  await serveApi(context);
  await openShare(page, 'Shared once');
  const link = await makeShortLink(page, '7');
  const reader = await context.newPage();
  await reader.addInitScript(() => {
    (window as unknown as { clipboardWrites: string[] }).clipboardWrites = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { (window as unknown as { clipboardWrites: string[] }).clipboardWrites.push(text); } } });
    Object.defineProperty(navigator, 'share', { value: async (data: ShareData) => { (window as unknown as { shared?: ShareData }).shared = data; } });
  });
  await reader.goto(link);
  await expect(reader).toHaveURL(/\/read\.html#doc=3\./);
  // Share is the primary action, top right, after Edit; both stay in view while scrolling.
  const share = reader.locator('#read-share');
  await expect(share).toBeVisible();
  const [shareBox, editBox] = [(await share.boundingBox())!, (await reader.locator('#edit-copy').boundingBox())!];
  expect(shareBox.x).toBeGreaterThan(editBox.x);
  await share.click();
  const sheet = dialog(reader);
  await expect(sheet.locator('#share-opened-url')).toHaveValue(link);
  await expect(sheet.locator('.share-opened-note')).toContainText('Expires');
  // Nothing is uploaded to copy the same link; no expiry is asked for it.
  const opened = sheet.locator('.share-opened');
  await expect(opened.locator('select')).toHaveCount(0);
  await opened.getByRole('button', { name: 'Copy link' }).click();
  await expect(opened.locator('.share-status')).toHaveText('Link copied.');
  expect(await reader.evaluate(() => (window as unknown as { clipboardWrites: string[] }).clipboardWrites)).toEqual([link]);
  // Share… (the device's share sheet) is offered only on touch devices; on desktop Copy link covers it.
  await expect(opened.locator('#share-opened-system')).toHaveCount(0);

  // A page opened from a full link has no short link to offer.
  await reader.keyboard.press('Escape');
  const full = reader.url();
  const plain = await context.newPage();
  await plain.goto(full.replace(/^.*\/read\.html/, '/read.html'));
  await plain.evaluate(() => sessionStorage.clear());
  await plain.reload();
  await plain.locator('#read-share').click();
  await expect(dialog(plain).locator('.share-opened')).toHaveCount(0);
});

test('on a touch device Share… opens the share sheet, and a refused sheet copies the link', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  await serveApi(context);
  const page = await context.newPage();
  await openShare(page, 'Shared on a phone');
  const link = await makeShortLink(page, '1');
  const reader = await context.newPage();
  await reader.addInitScript(() => {
    const w = window as unknown as { clipboardWrites: string[]; shared: ShareData[]; refuse: boolean };
    w.clipboardWrites = []; w.shared = []; w.refuse = false;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { w.clipboardWrites.push(text); } } });
    Object.defineProperty(navigator, 'share', { value: async (data: ShareData) => {
      if (w.refuse) throw new DOMException('Refused', 'NotAllowedError');
      w.shared.push(data);
    } });
  });
  await reader.goto(link);
  await reader.locator('#read-share').click();
  const opened = dialog(reader).locator('.share-opened');
  await opened.locator('#share-opened-system').click();
  expect(await reader.evaluate(() => (window as unknown as { shared: ShareData[] }).shared.map((data) => data.url))).toEqual([link]);
  await reader.evaluate(() => { (window as unknown as { refuse: boolean }).refuse = true; });
  await opened.locator('#share-opened-system').click();
  await expect(opened.locator('.share-status')).toHaveText('Link copied.');
  expect(await reader.evaluate(() => (window as unknown as { clipboardWrites: string[] }).clipboardWrites)).toEqual([link]);
  await context.close();
});

test('an owner can publish a link preview; crawlers see it and browsers open the document (#514)', async ({ page, context }) => {
  const api = await serveApi(context);
  await page.addInitScript((key) => localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key), OWNER_KEY);
  await openShare(page, 'Secret body text');
  await page.locator('#share-short-toggle').click();
  const toggle = dialog(page).getByLabel('Show title in link previews');
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(page.locator('#share-short-preview-title')).toHaveValue('Короткая ссылка');
  await page.locator('#share-short-preview-description').fill('A public line about it');
  // The card is drawn in the browser and shown before anything is uploaded (#514 step 2).
  const card = dialog(page).locator('#share-short-preview-card');
  await expect(card).toBeVisible();
  await expect.poll(() => card.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1200);
  expect(api.seen).toEqual([]);
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready');
  const link = await page.locator('#share-short-url').inputValue();
  expect(link).toMatch(new RegExp(`^${API_HOST.replace(/\./g, '\\.')}/p/[0-9A-Za-z]{10}#[A-Za-z0-9_-]{22}$`));
  const post = api.seen.find((request) => request.method === 'POST')!;
  expect(new URL(post.url).searchParams.get('previewTitle')).toBe('Короткая ссылка');
  expect(post.body!.toString('latin1')).not.toContain('Secret');

  // A crawler gets the preview without the fragment; the key never reaches the server.
  // (Without the fragment the page cannot open anything and says so.)
  const crawler = await context.newPage();
  await crawler.goto(link.split('#')[0]);
  await expect(crawler.locator('meta[property="og:title"]')).toHaveAttribute('content', 'Короткая ссылка · TypeBridge');
  await expect(crawler.locator('meta[property="og:description"]')).toHaveAttribute('content', 'A public line about it');
  await expect(crawler.locator('#m')).toHaveText('This link is incomplete. Ask the sender for the whole link.');
  const imageUrl = await crawler.locator('meta[property="og:image"]').getAttribute('content');
  expect(imageUrl).toBe(`${link.split('#')[0]}/og.png`);
  const upload = api.seen.find((request) => request.method === 'PUT')!;
  expect(upload.url).toMatch(/\/api\/v1\/s\/[0-9A-Za-z]{10}\/preview-image$/);
  expect(upload.headers['x-delete-token']).toBeTruthy();
  expect(upload.body?.length ?? 0).toBeGreaterThan(1000);
  await expect(page.locator('#share-short-status')).not.toContainText('could not be uploaded');
  const cardPage = await context.newPage();
  const served = await cardPage.goto(imageUrl!);
  expect(served!.headers()['content-type']).toBe('image/png');
  const png = await served!.body();
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  const key = link.split('#')[1];
  expect(api.seen.some((request) => request.url.includes(key))).toBe(false);

  // A browser follows on to /s/ with the key and shows the document.
  const reader = await context.newPage();
  await reader.goto(link);
  await expect(reader).toHaveURL(/\/read\.html#doc=3\./);
  await expect(reader.locator('#read-text')).toContainText('Secret body text');
});

test('link previews are offered only with an owner key or a signed-in account', async ({ page, context }) => {
  await serveApi(context);
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await expect(dialog(page).getByLabel('Show title in link previews')).toBeHidden();
});

/** Saves the owner key; `window.blockLinkList = true` later makes keeping delete tokens fail. */
async function ownerWithBlockableList(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key);
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name: string, value: string) {
      if (name === 'typebridge.shortLinks.v1' && (window as unknown as { blockLinkList?: boolean }).blockLinkList) throw new DOMException('denied', 'QuotaExceededError');
      return setItem.call(this, name, value);
    };
  }, OWNER_KEY);
}

/** The API requests the page made, in order, without CORS preflights. */
const calls = (api: { seen: { method: string; url: string }[] }) => api.seen.filter((request) => request.method !== 'OPTIONS').map((request) => request.method);

test('a preview link whose token cannot be kept is deleted at once, before any card upload (#520, #521 review)', async ({ page, context }) => {
  const api = await serveApi(context);
  await ownerWithBlockableList(page);
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await dialog(page).getByLabel('Show title in link previews').check();
  // Storage starts refusing after the preview was offered.
  await page.evaluate(() => { (window as unknown as { blockLinkList: boolean }).blockLinkList = true; });
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('the link with a public preview was not kept');
  // Made, then deleted straight away: no card upload, no extension, nothing handed out.
  await expect.poll(() => calls(api)).toEqual(['POST', 'DELETE']);
  // A request is recorded before the test API handles it: wait for the end state, not a step.
  await expect.poll(() => api.store.rows.size).toBe(0);
  await expect(page.locator('#share-short-url')).toBeHidden();
});

test('the public preview fields follow the typing switch, its shortcut and their length limit (#632)', async ({ page, context }) => {
  await serveApi(context);
  await page.addInitScript((key) => localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key), OWNER_KEY);
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await dialog(page).getByLabel('Show title in link previews').check();
  const title = page.locator('#share-short-preview-title');
  const description = page.locator('#share-short-preview-description');
  await title.fill('');
  await title.pressSequentially('privet');
  await expect(title).toHaveValue('привет');
  await title.press('Control+Shift+Space');
  await expect(dialog(page).getByRole('button', { name: 'Typing: Latin', exact: true })).toBeVisible();
  await expect(dialog(page).getByRole('status').filter({ hasText: 'Typing mode: Latin.' })).toHaveText('Typing mode: Latin.');
  await expect(page.locator('#enabled')).not.toBeChecked();
  await description.pressSequentially('mir');
  await expect(description).toHaveValue('mir');
  await description.press('Control+Shift+Space');
  await expect(dialog(page).getByRole('button', { name: 'Typing: Кириллица', exact: true })).toBeVisible();
  await expect(page.locator('#enabled')).toBeChecked();
  // Converted letters obey the limit as plain ones do. (At the limit WebKit withholds the key,
  // so "sh" becoming one letter is not tried there.)
  const full = 'я'.repeat(Number(await title.getAttribute('maxlength')));
  await title.fill(full);
  await title.press('End');
  await title.pressSequentially('sha');
  await expect(title).toHaveValue(full);
});

test('a kept preview link stays listed when the dialog moves on during the card upload (#520)', async ({ page, context }) => {
  const api = await serveApi(context);
  await page.addInitScript((key) => localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key), OWNER_KEY);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let uploading!: () => void;
  const started = new Promise<void>((resolve) => { uploading = resolve; });
  await context.route(`${API_HOST}/api/v1/s/*/preview-image`, async (route) => { uploading(); await held; await route.fallback(); });
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await dialog(page).getByLabel('Show title in link previews').check();
  await page.locator('#share-short-create').click();
  await started;
  await page.locator('#share-short-preview-title').fill('Changed while uploading');
  release();
  await expect.poll(() => calls(api)).toEqual(['POST', 'PUT']);
  await expect.poll(() => api.store.images.size).toBe(1);
  await expect(page.locator('#share-short-url')).toBeHidden();
  // Not deleted: its token is kept, so Documents → Shared by me can delete it.
  expect(api.store.rows.size).toBe(1);
  expect(await savedLinks(page)).toBe(1);
});

test('an unkept preview link whose cleanup fails is retried, never left behind silently (#521 review)', async ({ page, context }) => {
  const api = await serveApi(context);
  await ownerWithBlockableList(page);
  // Every DELETE fails until the network comes back.
  let online = false;
  await context.route(`${API_HOST}/api/v1/s/*`, async (route) => {
    if (route.request().method() === 'DELETE' && !online) return route.abort('internetdisconnected');
    return route.fallback();
  });
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await dialog(page).getByLabel('Show title in link previews').check();
  await page.locator('#share-short-expiry').selectOption('never');
  await page.evaluate(() => { (window as unknown as { blockLinkList: boolean }).blockLinkList = true; });
  await page.locator('#share-short-create').click();
  // The link is not handed out, and the failed cleanup is said, not swallowed.
  await expect(page.locator('#share-short-status')).toHaveText('A link this browser could not keep has not been deleted yet. TypeBridge keeps trying while this page is open.', { timeout: 10_000 });
  await expect(page.locator('#share-short-url')).toBeHidden();
  expect(api.store.rows.size).toBe(1);
  // Even if it is never deleted, it is not a Never link: it was made for one day and its expiry was
  // never extended, because its delete token was not kept.
  const [row] = [...api.store.rows.values()];
  expect(row.meta.expiresAt).not.toBeNull();
  expect(row.meta.expiresAt! - row.meta.createdAt).toBe(DAY);
  expect(api.seen.some((request) => request.method === 'PATCH')).toBe(false);
  // Opening Short link again (here: in a new Share dialog) retries the pending deletion.
  online = true;
  await page.keyboard.press('Escape');
  await page.locator('#share-open').click();
  await page.locator('#share-short-toggle').click();
  await expect.poll(() => api.store.rows.size).toBe(0);
});

test('the link preview is unavailable where the browser cannot keep delete tokens (#521)', async ({ page, context }) => {
  await serveApi(context);
  await ownerWithBlockableList(page);
  await page.addInitScript(() => { (window as unknown as { blockLinkList: boolean }).blockLinkList = true; });
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await expect(dialog(page).getByLabel('Show title in link previews')).toBeDisabled();
  await expect(page.locator('#share-short-preview-blocked')).toBeVisible();
});

test('a Never preview link is made for one day and extended once its delete token is kept (#521)', async ({ page, context }) => {
  const api = await serveApi(context);
  await page.addInitScript((key) => localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key), OWNER_KEY);
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await dialog(page).getByLabel('Show title in link previews').check();
  await page.locator('#share-short-expiry').selectOption('never');
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready. Never expires.');
  const calls = api.seen.filter((request) => request.method !== 'OPTIONS').map((request) => `${request.method} ${new URL(request.url).search}`);
  expect(calls.slice(0, 2)).toEqual([expect.stringMatching(/^POST \?expires=1&previewTitle=/), 'PATCH ?expires=never']);
  const [row] = [...api.store.rows.values()];
  expect(row.meta.expiresAt).toBeNull();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('typebridge.shortLinks.v1') ?? '[]') as { expiresAt: number | null }[]);
  expect(saved.map((item) => item.expiresAt)).toEqual([null]);
});

/**
 * Saves the owner key; then, from the write that keeps the unconfirmed record (`expiryUnconfirmed`),
 * `failGuard` refuses that write and `failAfterGuard` refuses every later write of the made-links list.
 */
async function ownerWithListWriteFailure(page: Page, mode: 'failGuard' | 'failAfterGuard'): Promise<void> {
  await page.addInitScript(([key, failure]) => {
    localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key);
    const setItem = Storage.prototype.setItem;
    let guarded = false;
    Storage.prototype.setItem = function (name: string, value: string) {
      if (name === 'typebridge.shortLinks.v1') {
        const guard = value.includes('expiryUnconfirmed');
        if (failure === 'failGuard' && guard) throw new DOMException('denied', 'QuotaExceededError');
        if (failure === 'failAfterGuard' && guarded) throw new DOMException('denied', 'QuotaExceededError');
        if (guard) guarded = true;
      }
      return setItem.call(this, name, value);
    };
  }, [OWNER_KEY, mode] as const);
}

const savedRecords = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('typebridge.shortLinks.v1') ?? '[]') as { id: string; expiresAt: number | null; expiryUnconfirmed?: boolean; createdAt: number }[]);

async function makeNeverPreviewLink(page: Page): Promise<void> {
  await openShare(page, 'text');
  await page.locator('#share-short-toggle').click();
  await dialog(page).getByLabel('Show title in link previews').check();
  await page.locator('#share-short-expiry').selectOption('never');
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready');
}

test('a Never preview link whose extension reply is lost stays listed with no expiry (#521 review)', async ({ page, context }) => {
  const api = await serveApi(context);
  await page.addInitScript((key) => localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key), OWNER_KEY);
  // The server applies the extension, but its reply never arrives.
  await context.route(`${API_HOST}/api/v1/s/*`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const id = new URL(route.request().url()).pathname.split('/').pop()!;
    await api.store.setExpiry(id, null);
    return route.abort('connectionreset');
  });
  await makeNeverPreviewLink(page);
  const status = page.locator('#share-short-status');
  await expect(status).toContainText('Expiry not confirmed');
  // It does not claim the one day (nor any date) that the server may no longer have.
  await expect(status).not.toContainText('expires in 1 day');
  await expect(status).not.toContainText('Expires ');
  const [row] = [...api.store.rows.entries()];
  expect(row[1].meta.expiresAt).toBeNull();
  const saved = await savedRecords(page);
  expect(saved.map((item) => [item.id, item.expiresAt, item.expiryUnconfirmed])).toEqual([[row[0], null, true]]);

  // Shared by me lists it, says the expiry is unconfirmed, and can delete it.
  await page.keyboard.press('Escape');
  await openSharedByMe(page);
  const item = page.locator('#shared-by-me-list li');
  await expect(item).toContainText(`/p/${row[0]}`);
  await expect(item).toContainText('Expiry not confirmed');
  // Had the extension not been applied, the link would have expired and been cleaned up: Delete
  // then takes it off the list instead of failing forever.
  api.store.rows.delete(row[0]);
  await page.getByRole('button', { name: `Delete short link ${row[0]}` }).click();
  await expect(page.locator('#shared-by-me-status')).toHaveText('This short link no longer exists (it expired or was deleted). Removed from the list.');
  await expect(page.locator('#shared-by-me-empty')).toBeVisible();
  expect(await savedLinks(page)).toBe(0);
});

test('a Never preview link stays listed when keeping its final expiry fails (#521 review)', async ({ page, context }) => {
  const api = await serveApi(context);
  await ownerWithListWriteFailure(page, 'failAfterGuard');
  await makeNeverPreviewLink(page);
  await expect(page.locator('#share-short-status')).toContainText('Short link ready. Never expires.');
  expect(calls(api).slice(0, 2)).toEqual(['POST', 'PATCH']);
  const [row] = [...api.store.rows.entries()];
  expect(row[1].meta.expiresAt).toBeNull();
  // The record written before the extension remains: no expiry, so it is listed and never pruned.
  expect((await savedRecords(page)).map((item) => [item.id, item.expiresAt, item.expiryUnconfirmed])).toEqual([[row[0], null, true]]);
  await page.keyboard.press('Escape');
  await openSharedByMe(page);
  await expect(page.locator('#shared-by-me-list li')).toContainText(`/p/${row[0]}`);
});

test('a Never preview link is not extended when the record kept before the extension cannot be written (#521 review)', async ({ page, context }) => {
  const api = await serveApi(context);
  await ownerWithListWriteFailure(page, 'failGuard');
  await makeNeverPreviewLink(page);
  await expect(page.locator('#share-short-status')).toContainText('The longer expiry could not be set, so it expires in 1 day');
  expect(calls(api)).not.toContain('PATCH');
  const [row] = [...api.store.rows.values()];
  expect(row.meta.expiresAt! - row.meta.createdAt).toBe(DAY);
  const saved = await savedRecords(page);
  expect(saved.map((item) => [item.expiresAt, item.expiryUnconfirmed])).toEqual([[row.meta.expiresAt, undefined]]);
});

test('Shared by me shows a link’s public preview and removes it while the link keeps opening (#514)', async ({ page, context }) => {
  const api = await serveApi(context);
  await page.addInitScript((key) => localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key), OWNER_KEY);
  // Never: the record is rewritten while the expiry is set, and keeps the title.
  await makeNeverPreviewLink(page);
  const link = await page.locator('#share-short-url').inputValue();
  const id = new URL(link).pathname.split('/').pop()!;
  expect(api.store.images.size).toBe(1);
  await page.reload();
  await expect(page.locator('#editor')).toBeEnabled();
  await openSharedByMe(page);
  const item = page.locator('#shared-by-me-list li');
  const status = page.locator('#shared-by-me-status');
  await expect(item).toContainText(`/p/${id}`);
  await expect(item).toContainText('Never expires. Public preview: “Короткая ссылка”.');

  // A failure keeps the row, the button and the focus.
  let online = false;
  await context.route(`${API_HOST}/api/v1/s/*/preview`, async (route) => (online ? route.fallback() : route.abort('internetdisconnected')));
  const remove = page.getByRole('button', { name: `Remove preview of short link ${id}` });
  await remove.focus();
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Could not remove the preview. Try again.');
  await expect(remove).toBeFocused();
  await expect(item).toContainText('Public preview');

  online = true;
  await page.keyboard.press('Enter');
  await expect(status).toHaveText('Preview removed. The link still opens. Sites that already showed the preview may keep it for a while.');
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole('button', { name: `Delete short link ${id}` })).toBeFocused();
  await expect(item).not.toContainText('Public preview');
  await expect(item).toContainText(`/s/#${id}`);
  expect(api.store.images.size).toBe(0);
  // The document's own title stays with the link; the public one is gone.
  expect(await page.evaluate(() => localStorage.getItem('typebridge.shortLinks.v1'))).not.toContain('previewTitle');

  // Crawlers get the generic card; the posted address still opens the document.
  const reader = await context.newPage();
  await reader.goto(link.split('#')[0]);
  await expect(reader.locator('meta[property="og:title"]')).not.toHaveAttribute('content', /Короткая ссылка/);
  await reader.goto('about:blank');
  await reader.goto(link);
  await expect(reader).toHaveURL(/\/read\.html#doc=3\./);
  await expect(reader.locator('#read-text')).toContainText('text');
});

test('Shared by me offers Remove preview for an older link whose record does not mention one (#622)', async ({ page, context }) => {
  const api = await serveApi(context);
  await page.addInitScript((key) => localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key), OWNER_KEY);
  await makeNeverPreviewLink(page);
  const [id] = [...api.store.rows.keys()];
  await page.keyboard.press('Escape');
  // As kept before the title was recorded.
  await page.evaluate(() => {
    const key = 'typebridge.shortLinks.v1';
    const records = JSON.parse(localStorage.getItem(key)!) as { previewTitle?: string }[];
    localStorage.setItem(key, JSON.stringify(records.map((record) => ({ ...record, previewTitle: undefined }))));
  });
  await openSharedByMe(page);
  const item = page.locator('#shared-by-me-list li');
  await expect(item).toContainText('Never expires. May have a public preview.');
  expect(api.store.rows.get(id)!.meta.preview).not.toBeNull();
  await page.getByRole('button', { name: `Remove preview of short link ${id}` }).click();
  await expect(page.locator('#shared-by-me-status')).toHaveText('The link has no public preview now and still opens. Sites that already showed one may keep it for a while.');
  expect(api.store.rows.get(id)!.meta.preview).toBeNull();
  await expect(item).not.toContainText('public preview');
  await expect(item.getByRole('button')).toHaveText(['Copy', 'Delete']);
  await expect(page.getByRole('button', { name: `Delete short link ${id}` })).toBeFocused();
});

test('removing the preview of a link that is gone takes it off the list (#514)', async ({ page, context }) => {
  const api = await serveApi(context);
  await page.addInitScript((key) => localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key), OWNER_KEY);
  await makeNeverPreviewLink(page);
  const [id] = [...api.store.rows.keys()];
  await page.keyboard.press('Escape');
  await openSharedByMe(page);
  api.store.rows.delete(id);
  await page.getByRole('button', { name: `Remove preview of short link ${id}` }).click();
  await expect(page.locator('#shared-by-me-status')).toHaveText('This short link no longer exists (it expired or was deleted). Removed from the list.');
  await expect(page.locator('#shared-by-me-empty')).toBeVisible();
  expect(await savedLinks(page)).toBe(0);
});

test('encrypted short links carry only opted-in structured parameters', async ({ page, context }) => {
  await serveApi(context);
  await page.goto('/editor.html');
  const editor = page.locator('#editor');
  await expect(editor).toBeEnabled();
  await editor.fill('```calc\ninput pt = {x: 1, y: 2}\ntotal = pt.x + pt.y\n```\n\n::button[Move]{apply="{pt: {x: 4, y: 5}}"}\n\n:value[total]');
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('markdown');
  await page.locator('#doc-menu-open').click();
  // Persistence requires a first saved revision before the rendered view mounts.
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await page.locator('#document-view-preview').click();
  await page.locator('#rendered-document').getByRole('button', { name: 'Move', exact: true }).click();
  await expect(page.locator('#rendered-document output')).toHaveText('9');
  await expect(page.locator('#editable-input-status')).toHaveText('Inputs saved on this device.');
  await page.locator('#share-open').click();
  await dialog(page).getByLabel('Include current parameters').check();
  await expect(page.locator('#share-copy')).toBeEnabled();
  const link = await makeShortLink(page);
  const reader = await context.newPage();
  await reader.goto(link);
  await expect(reader.locator('#read-text output')).toHaveText('9');
  await reader.locator('#reader-input-reset').click();
  await expect(reader.locator('#read-text output')).toHaveText('3');
  await page.reload();
  await expect(page.locator('#rendered-document output')).toHaveText('9');
});

/** The made-links list as it is stored. */
const storedLinks = (page: Page) => page.evaluate(() => localStorage.getItem('typebridge.shortLinks.v1') ?? '');

/** Records what is written to the clipboard, or refuses it. */
async function stubClipboard(page: Page, refuse = false): Promise<() => Promise<string[]>> {
  await page.addInitScript((refused) => {
    const writes: string[] = [];
    Object.defineProperty(window, 'clipboardWrites', { value: writes });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { if (refused) throw new DOMException('Refused', 'NotAllowedError'); writes.push(text); } } });
  }, refuse);
  return () => page.evaluate(() => (window as unknown as { clipboardWrites: string[] }).clipboardWrites);
}

test('a link made earlier can be copied from Shared by me and opened (#568)', async ({ page, context }) => {
  const api = await serveApi(context);
  const writes = await stubClipboard(page);
  await openShare(page, 'Copied the next day');
  const link = await makeShortLink(page);
  const id = new URL(link).hash.slice(1, 11);
  await page.reload();
  await expect(page.locator('#editor')).toBeEnabled();
  await openSharedByMe(page);
  const item = page.locator('#shared-by-me-list li');
  await expect(item.locator('strong')).toHaveText('Короткая ссылка');
  await expect(item).toContainText('Expires');
  await item.getByRole('button', { name: `Copy short link ${id} for Короткая ссылка` }).click();
  await expect(page.locator('#shared-by-me-status')).toHaveText('Short link copied.');
  // Copying keeps Documents open, and sends nothing.
  await expect(page.locator('#doc-menu')).toBeVisible();
  expect(await writes()).toEqual([link]);
  expect(calls(api)).toEqual(['POST']);
  const reader = await context.newPage();
  await reader.goto((await writes())[0]);
  await expect(reader.locator('#read-text')).toContainText('Copied the next day');
  // The key is kept in this browser only.
  const key = link.split('.').pop()!;
  expect(await storedLinks(page)).toContain(key);
  expect(JSON.stringify(api.seen.map(({ url, headers }) => [url, headers]))).not.toContain(key);
});

test('a refused clipboard leaves the link selected for manual copying (#568)', async ({ page, context }) => {
  await serveApi(context);
  await stubClipboard(page, true);
  await openShare(page, 'text');
  const link = await makeShortLink(page);
  await page.keyboard.press('Escape');
  await openSharedByMe(page);
  await page.locator('#shared-by-me-list').getByRole('button', { name: 'Copy short link' }).click();
  await expect(page.locator('#shared-by-me-status')).toContainText('Copy unavailable');
  const manual = page.locator('#shared-by-me-list input');
  await expect(manual).toHaveValue(link);
  await expect(manual).toBeFocused();
});

for (const mode of ['a private document', 'Private session'] as const) test(`${mode} keeps no key or title of its short link, only Delete (#568)`, async ({ page, context }) => {
  const api = await serveApi(context);
  await openShare(page, 'private text');
  await page.keyboard.press('Escape');
  if (mode === 'Private session') await setPrivateSession(page, true);
  else await setAutosave(page, false);
  await page.locator('#share-open').click();
  const link = await makeShortLink(page);
  await page.keyboard.press('Escape');
  const stored = await storedLinks(page);
  expect(Object.keys((JSON.parse(stored) as object[])[0]).sort()).toEqual(['createdAt', 'deleteToken', 'expiresAt', 'id', 'noPreview']);
  expect(stored).not.toContain(link.split('.').pop()!);
  await openSharedByMe(page);
  const item = page.locator('#shared-by-me-list li');
  await expect(item).toContainText('Copy is not available for links made earlier, for private documents');
  await expect(item).not.toContainText('Короткая ссылка');
  await expect(item.getByRole('button')).toHaveText(['Delete']);
  await item.getByRole('button').click();
  await expect(page.locator('#shared-by-me-status')).toHaveText('Short link deleted. It no longer opens.');
  expect(api.store.rows.size).toBe(0);
});

test('Clear saved data and Clear local data erase keys and titles, and Delete still works (#568)', async ({ page, context }) => {
  const api = await serveApi(context);
  await openShare(page, 'first document');
  const first = (await makeShortLink(page)).split('.').pop()!;
  await page.keyboard.press('Escape');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await documentAction(page, '#new-draft');
  await expect(page.locator('#editor')).toHaveValue('');
  await page.locator('#draft-title').fill('Второй документ');
  await page.locator('#editor').fill('second document');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await page.locator('#share-open').click();
  const second = (await makeShortLink(page)).split('.').pop()!;
  await page.keyboard.press('Escape');

  await documentAction(page, '#clear-document-data');
  await page.getByRole('dialog', { name: 'Clear this document’s saved data?' }).getByRole('button', { name: 'Clear saved data', exact: true }).click();
  await expect.poll(() => storedLinks(page)).not.toContain(second);
  expect(await storedLinks(page)).not.toContain('Второй');
  expect(await storedLinks(page)).toContain(first);
  await openSharedByMe(page);
  await expect(page.locator('#shared-by-me-list').getByRole('button', { name: 'Copy short link' })).toHaveCount(1);
  await closeDocuments(page);

  await openShortLinkSettings(page);
  await page.locator('#clear-local-data').click();
  const clear = page.getByRole('dialog', { name: 'Clear local data?' });
  await expect(clear).toContainText('Short links you made stay online until they expire; you can still delete them, but no longer copy them, in Documents → Shared by me.');
  await clear.getByRole('button', { name: 'Clear local data', exact: true }).click();
  await expect(page.getByText('All local data was cleared', { exact: true })).toBeVisible();
  const stored = await storedLinks(page);
  expect(stored).not.toContain(first);
  expect(stored).not.toContain('Короткая');
  await expect(page.locator('#editor')).toBeEnabled();
  await openSharedByMe(page);
  const buttons = page.locator('#shared-by-me-list').getByRole('button');
  await expect(buttons).toHaveText(['Delete', 'Delete']);
  await buttons.first().click();
  await expect(buttons).toHaveCount(1);
  await expect(buttons).toBeFocused();
  await buttons.click();
  await expect(page.locator('#shared-by-me-empty')).toBeVisible();
  expect(api.store.rows.size).toBe(0);
});

test('a link made on the reading page is listed with its title (#568)', async ({ page, context }) => {
  await serveApi(context);
  await openShare(page, 'From a reader');
  const full = await page.locator('#share-url').inputValue();
  const reader = await context.newPage();
  await reader.goto(full);
  await reader.locator('#read-share').click();
  await reader.locator('#share-short-toggle').click();
  await expect(reader.locator('.share-short-manage')).toContainText('when remembering shared documents is off; those can only be deleted');
  await reader.locator('#share-short-create').click();
  await expect(reader.locator('#share-short-status')).toContainText('Short link ready');
  await page.keyboard.press('Escape');
  await openSharedByMe(page);
  await expect(page.locator('#shared-by-me-list li strong')).toHaveText('Короткая ссылка');
  await expect(page.locator('#shared-by-me-list').getByRole('button', { name: 'Copy short link' })).toBeVisible();
});


test('public preview has an accessible typing control with the shortcut disabled (#635)', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await serveApi(context);
  await page.addInitScript((key) => {
    localStorage.setItem('typebridge.shortLinkOwnerKey.v1', key);
    localStorage.setItem('typebridge.transliteration.shortcut.v1', 'off');
  }, OWNER_KEY);
  await openShare(page, 'Original document stays intact');
  await page.locator('#share-short-toggle').click();
  await dialog(page).getByLabel('Show title in link previews').check();
  const title = page.locator('#share-short-preview-title');
  const description = page.locator('#share-short-preview-description');
  const mode = dialog(page).locator('#share-typing-mode');
  await expect(mode).toHaveText('Typing: Кириллица');
  await expect(mode).toBeInViewport();
  await title.fill('');
  await title.pressSequentially('privet');
  await expect(title).toHaveValue('привет');
  await mode.focus();
  await mode.press('Enter');
  await expect(mode).toBeFocused();
  await expect(mode).toHaveText('Typing: Latin');
  await expect(dialog(page).getByRole('status').filter({ hasText: 'Typing mode: Latin.' })).toHaveText('Typing mode: Latin.');
  await description.pressSequentially('mir');
  await expect(description).toHaveValue('mir');
  await expect(title).toHaveValue('привет');
  await mode.click();
  await expect(mode).toHaveText('Typing: Кириллица');
  await description.press('End');
  await description.pressSequentially(' da');
  await expect(description).toHaveValue('mir да');
  await expect(title).toHaveValue('привет');
  await mode.click();
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('#editor')).toHaveValue('Original document stays intact');
  await page.locator('#share-open').click();
  await page.locator('#share-short-toggle').click();
  await dialog(page).getByLabel('Show title in link previews').check();
  await expect(dialog(page).locator('#share-typing-mode')).toHaveText('Typing: Latin');
  expect(api.seen.filter(request => request.method === 'POST')).toEqual([]);
});
