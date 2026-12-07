import { expect, test, type BrowserContext, type Page } from '@playwright/test';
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
  return { store, seen, advance: (ms: number) => (now += ms) };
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

async function makeShortLink(page: Page, expiry?: string): Promise<string> {
  await page.locator('#share-short-toggle').click();
  if (expiry) await page.locator('#share-short-expiry').selectOption(expiry);
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready');
  return page.locator('#share-short-url').inputValue();
}

async function manageLinks(page: Page): Promise<void> {
  if (await dialog(page).isVisible()) await page.keyboard.press('Escape');
  await page.locator('#settings-open').click();
  await expect(page.locator('#short-link-settings')).toBeVisible();
}

async function expectKept(page: Page, count: number): Promise<void> {
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('typebridge.shortLinks.v1') ?? '[]').length)).toBe(count);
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
  await expectKept(page, 1);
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
  await manageLinks(page);
  await page.locator('#share-short-owner-toggle').click();
  await page.locator('#share-short-owner-key').fill(OWNER_KEY);
  await page.locator('#share-short-owner-save').click();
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
  // but it stays deletable from the list of links made in this browser, also after reopening.
  const made = [...api.store.rows.keys()][0];
  await dialog(page).locator('#share-options-toggle').click();
  await dialog(page).locator('#share-edit').uncheck();
  await expect(page.locator('#share-short-url')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await page.locator('#share-open').click();
  await page.locator('#share-short-toggle').click();
  await expectKept(page, 1);
  await expect(dialog(page).locator('#share-short-made-toggle, #share-short-owner-toggle')).toHaveCount(0);
  await manageLinks(page);
  await page.locator('#share-short-made-toggle').click();
  await expect(page.locator('#share-short-made-list li')).toContainText(`/s/#${made}`);
  await expect(page.locator('#share-short-made-list li')).toContainText('Never expires.');
  await page.getByRole('button', { name: `Delete short link ${made}` }).click();
  await expect(page.locator('#short-link-settings-status')).toHaveText('Short link deleted. It no longer opens.');
  expect(api.store.rows.size).toBe(0);
  await expect(page.locator('#share-short-made-toggle')).toHaveText('Short links made in this browser (0)');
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
  await expectKept(page, 1);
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
  await expectKept(page, 2);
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


test('Settings manages pre-existing links without signing in, including failed deletion and owner-key removal (#483)', async ({ page, context }) => {
  const api = await serveApi(context);
  await openShare(page, 'older document');
  await makeShortLink(page);
  const id = [...api.store.rows.keys()][0];
  await page.reload();
  await manageLinks(page);
  await expect(page.locator('#account-summary')).toHaveText('Not signed in.');
  await page.locator('#share-short-made-toggle').click();
  const remove = page.getByRole('button', { name: `Delete short link ${id}` });
  await expect(remove).toBeVisible();
  await context.route(`${API_HOST}/api/v1/s/${id}`, route => route.fulfill({ status: 503 }));
  await remove.click();
  await expect(page.locator('#short-link-settings-status')).toContainText('could not be deleted');
  await expect(remove).toBeEnabled();
  await context.unroute(`${API_HOST}/api/v1/s/${id}`);
  await remove.click();
  await expect(page.locator('#share-short-made-toggle')).toHaveText('Short links made in this browser (0)');
  await page.locator('#share-short-owner-toggle').click();
  await page.locator('#share-short-owner-key').fill(OWNER_KEY);
  await page.locator('#share-short-owner-save').click();
  await expect(page.locator('#short-link-settings-status')).toContainText('Owner key saved');
  await page.locator('#share-short-owner-key').fill('');
  await page.locator('#share-short-owner-save').click();
  await expect(page.locator('#short-link-settings-status')).toContainText('Owner key removed');
  await page.locator('#settings-close').click();
  await page.locator('#share-open').click();
  await page.locator('#share-short-toggle').click();
  await expect(page.locator('#share-short-expiry option')).toHaveText(['1 day', '3 days', '7 days']);
});

test('host Settings manages a link made in its editor window (#483)', async ({ page, context }) => {
  const api = await serveApi(context);
  await page.goto('/');
  const editor = page.frameLocator('iframe').first();
  await expect(editor.locator('#editor')).toBeEnabled();
  await editor.locator('#editor').fill('host-owned synthetic document');
  await editor.locator('#share-open').click();
  await editor.locator('#share-short-toggle').click();
  await editor.locator('#share-short-create').click();
  await expect(editor.locator('#share-short-status')).toContainText('Short link ready');
  const id = [...api.store.rows.keys()][0];
  await editor.getByRole('button', { name: 'Close', exact: true }).click();
  await page.locator('#settings-open').click();
  await page.locator('#share-short-made-toggle').click();
  await page.getByRole('button', { name: `Delete short link ${id}` }).click();
  await expect(page.locator('#short-link-settings-status')).toHaveText('Short link deleted. It no longer opens.');
  expect(api.store.rows.size).toBe(0);
});


test('Settings reports a blocked owner-key write without blocking current-link sharing (#483)', async ({ page, context }) => {
  await serveApi(context);
  await openShare(page, 'synthetic document');
  await manageLinks(page);
  await page.evaluate(() => Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } }));
  await page.locator('#share-short-owner-toggle').click();
  await page.locator('#share-short-owner-key').fill(OWNER_KEY);
  await page.locator('#share-short-owner-save').click();
  await expect(page.locator('#short-link-settings-status')).toContainText('browser blocks site storage');
  await page.locator('#settings-close').click();
  await page.locator('#share-open').click();
  await makeShortLink(page);
  await expect(page.locator('#share-short-status')).toContainText('can be deleted only while this dialog is open');
  await page.locator('#share-short-delete').click();
  await expect(page.locator('#share-short-status')).toHaveText('Short link deleted. It no longer opens.');
});


test('Settings refreshes when a closed Share upload finishes (#483)', async ({ page, context }) => {
  await serveApi(context);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await context.route(`${API_HOST}/api/v1/s?**`, async route => { await held; await route.fallback(); });
  await openShare(page, 'synthetic document');
  await page.locator('#share-short-toggle').click();
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toHaveText('Uploading encrypted copy…');
  await manageLinks(page);
  await expect(page.locator('#share-short-made-toggle')).toHaveText('Short links made in this browser (0)');
  release();
  await expect(page.locator('#share-short-made-toggle')).toHaveText('Short links made in this browser (1)');
});


test('a slow deletion cannot withdraw a newer short link when storage is blocked (#483 review)', async ({ page, context }) => {
  const api = await serveApi(context);
  await openShare(page, 'synthetic document');
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key: string, value: string) {
      if (key === 'typebridge.shortLinks.v1') throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    };
  });
  const first = await makeShortLink(page);
  const id = new URL(first).hash.slice(1, 11);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await context.route(`${API_HOST}/api/v1/s/${id}`, async route => { await held; await route.fallback(); });
  await page.locator('#share-short-delete').click();
  await expect(page.locator('#share-short-delete')).toBeDisabled();
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready');
  await expect(page.locator('#share-short-url')).not.toHaveValue(first);
  const second = await page.locator('#share-short-url').inputValue();
  release();
  await expect.poll(() => api.store.rows.size).toBe(1);
  await expect(page.locator('#share-short-url')).toBeVisible();
  await expect(page.locator('#share-short-url')).toHaveValue(second);
  await expect(page.locator('#share-short-delete')).toBeEnabled();
  await page.locator('#share-short-delete').click();
  await expect(page.locator('#share-short-status')).toHaveText('Short link deleted. It no longer opens.');
  expect(api.store.rows.size).toBe(0);
});
