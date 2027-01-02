/** Real browser acceptance against the isolated loopback Worker. No route
 * mocks, remote accounts, production origin, replayed key, or fixture build. */
import { expect, test, type BrowserContext, type CDPSession, type Page, type Request } from '@playwright/test';
import { dialog, group, setUp, unlockWithCode } from './account-helpers';
import { closeSettings, documentAction, openSettings } from './settings-helpers';
import { readStoredDocs } from './storage-helpers';
import { inspectLiveRequest, type AuditRecipient } from './fixtures/live-share-audit';

const ORIGIN = 'http://127.0.0.1:4179';
const API_ORIGIN = 'http://127.0.0.1:4180';
const TITLE = 'Synthetic Live Share original';
const content = (marker: string) => '# Synthetic Live Share\n\nInitial text from owner.\n\n## Shared marker\n\n' + marker + '\n';
const INITIAL = content('VERSION-ONE');
const EDITED = content('VERSION-TWO');
const REMOTE = content('VERSION-THREE');
const LOCAL = content('PRIVATE-CONFLICT');
const live = (page: Page) => page.locator('section[aria-label="Live Share"]');
const controls = (page: Page) => page.locator('section[aria-label="Owner Live Share"]');
const status = (page: Page) => live(page).getByRole('status').first();
const editor = (page: Page) => page.locator('#editor');
const rendered = (page: Page) => page.locator('#rendered-document .active-doc');
const boot = (page: Page) => page.locator('#live-boot-message');
const welcomeStorage = { cookies: [], origins: [{ origin: ORIGIN, localStorage: [{ name: 'typebridge.welcomeSeen.v1', value: '1' }] }] };

type Capability = { href: string; id: string; epoch: string; token: string; key: string };
type HeaderRead = { ok: true; value: Record<string, string> } | { ok: false };
type Observation = { url: string; method: string; body: string; headers: Promise<HeaderRead>; startedOffline: boolean; offlineDisconnected: boolean };
function observe(context: BrowserContext, isOffline = () => false) {
  const requests: Observation[] = [];
  const byRequest = new Map<Request, Observation>();
  context.on('request', (req: Request) => {
    // Keep only in this test process, never print, attach a HAR, or upload a trace.
    // Start the complete-header read immediately. Retain any failure as a
    // distinct result rather than treating missing headers as an empty object
    // or letting an unhandled rejection expose the raw Playwright call log.
    const headers: Promise<HeaderRead> = req.allHeaders().then(value => ({ ok: true, value }), () => ({ ok: false }));
    const item = { url: req.url(), method: req.method(), body: req.postData() ?? '', headers, startedOffline: isOffline(), offlineDisconnected: false };
    requests.push(item); byRequest.set(req, item);
  });
  context.on('requestfailed', req => {
    const item = byRequest.get(req);
    if (item) item.offlineDisconnected = item.startedOffline && req.failure()?.errorText === 'net::ERR_INTERNET_DISCONNECTED';
    byRequest.delete(req);
  });
  context.on('requestfinished', req => { byRequest.delete(req); });
  return requests;
}
async function auditedHeaders(item: Observation): Promise<Record<string, string>> {
  const result = await item.headers;
  if (!result.ok) throw new Error('Cannot complete network containment audit: observed request headers unavailable.');
  return result.value;
}
async function drainHeaders(items: Observation[]): Promise<void> {
  // The list may grow while pending requests settle. Account for every item
  // observed during the drain, not only a snapshot of the initial array.
  let done = 0;
  while (done < items.length) {
    const batch = items.slice(done);
    await Promise.all(batch.map(auditedHeaders));
    done += batch.length;
  }
}
async function leaveAuditedOwnerWindow(page: Page, items: Observation[]): Promise<void> {
  // End the live document's real page lifetime first, while keeping the
  // Playwright Page/Request channels alive. about:blank is a local navigation,
  // not an ordinary account/editor boot or a request to another origin.
  await page.goto('about:blank', { waitUntil: 'load' });
  // Chromium's raw-header read races page closure. A final polling request
  // observed as the document was leaving must settle *before* closing the tab.
  // This fails closed if any complete-header read failed, and the final audit
  // still uses the same retained observations.
  await drainHeaders(items);
  await page.close();
}
function heads(items: Observation[], id: string) {
  return items.filter(r => r.method === 'GET' && new URL(r.url).pathname === '/api/v1/live/' + id).length;
}
function bodies(items: Observation[], id: string) {
  return items.filter(r => r.method === 'GET' && new URL(r.url).pathname === '/api/v1/live/' + id + '/content').length;
}
function writes(items: Observation[], id: string) {
  return items.filter(r => r.method === 'PUT' && new URL(r.url).pathname === '/api/v1/live/' + id).length;
}

async function finishSignIn(page: Page) {
  await dialog(page, 'Sign in').getByRole('textbox', { name: 'Email address' }).fill('preview@example.invalid');
  await dialog(page, 'Sign in').getByRole('button', { name: 'Send code' }).click();
  await dialog(page, 'Enter the code').getByRole('textbox', { name: 'Code' }).fill('424242');
  await dialog(page, 'Enter the code').getByRole('button', { name: 'Sign in' }).click();
}

async function manage(page: Page) {
  await documentAction(page, '#account-open');
  await dialog(page, 'Open from account').getByRole('button', { name: 'Manage Live Share for “' + TITLE + '”' }).click();
  await expect(controls(page)).toBeVisible({ timeout: 20_000 });
}

async function copyLink(page: Page, role: 'Edit' | 'View'): Promise<Capability> {
  // Explicit owner action uses the real Chromium clipboard. Clipboard read
  // permission is granted to this disposable context at the loopback origin.
  await page.bringToFront();
  await controls(page).getByRole('button', { name: 'Copy ' + role + ' link', exact: true }).click();
  await expect(controls(page).getByRole('status')).toContainText('Link copied.');
  const href = await page.evaluate(() => navigator.clipboard.readText());
  const url = new URL(href);
  const match = /^#live=1\.([a-f0-9]{32})\.[a-f0-9]{32}\.([1-9][0-9]{0,3})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(url.hash);
  expect(url.origin === ORIGIN && url.pathname === '/editor.html' && url.search === '?live=1' && !!match, 'valid clipboard capability').toBe(true);
  if (!match) throw new Error('Invalid synthetic capability');
  // Do not include the href, token or key in failed assertions.
  return { href, id: match[1]!, epoch: match[2]!, token: match[3]!, key: match[4]! };
}

/** Playwright's raw goto failure includes the complete synthetic URL in its
 * call log. Report the failed navigation without retaining that capability. */
async function navigateCapability(page: Page, grant: Capability): Promise<void> {
  try { await page.goto(grant.href); }
  catch { throw new Error('Synthetic Live Share navigation failed (capability omitted).'); }
}

async function openRecipient(page: Page, grant: Capability, mode: 'edit' | 'view', viewOnly = false) {
  await navigateCapability(page, grant);
  await expect(page.getByRole('button', { name: 'Open View (memory only)', exact: true })).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => page.evaluate(() => location.href === location.origin + '/editor.html?live=1'), {
    message: 'visible address was scrubbed', timeout: 10_000,
  }).toBe(true);
  await expect(page.locator('meta[name="referrer"][content="no-referrer"]')).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as { previewUncleanFetch: boolean }).previewUncleanFetch)).toBe(false);
  const edit = page.getByRole('button', { name: 'Open Edit — allow plaintext local recovery and automatic publishing', exact: true });
  if (viewOnly) await expect(edit).toHaveCount(0);
  else await expect(edit).toBeVisible();
  await (mode === 'edit' ? edit : page.getByRole('button', { name: 'Open View (memory only)', exact: true })).click();
  await expect(page.locator('html')).toHaveAttribute('data-live-mounted', '1', { timeout: 20_000 });
  await expect(live(page)).toBeVisible();
  await expect(status(page)).toContainText('Up to date');
  await expect(page.locator('#draft-title')).toHaveValue(TITLE);
  await expect(editor(page)).toHaveJSProperty('readOnly', mode === 'view');
}

async function openOriginal(page: Page, text: string) {
  await documentAction(page, '#account-open');
  await dialog(page, 'Open from account').getByRole('button', { name: /^Synthetic Live Share original/ }).click();
  await expect(page.locator('#status-line')).toContainText('Opened a copy of “' + TITLE + '” from your account.');
  await expect(editor(page)).toHaveValue(text);
}

async function windowFor(page: Page): Promise<{ cdp: CDPSession; id: number }> {
  const cdp = await page.context().newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  return { cdp, id: windowId };
}

/** Real headed Chromium windows under Xvfb. Separate top-level windows, not
 * tabs or fake visibility. Arrange them before each polling-dependent phase.
 * Only the active writer/owner is fronted before actions, never the passive
 * recipient to force a poll after a change. */
async function visibleWindows(active: Page, ...passive: Page[]) {
  const pages = [active, ...passive];
  expect([2, 3]).toContain(pages.length);
  const windows = await Promise.all(pages.map(windowFor));
  const width = pages.length === 2 ? 890 : 600;
  const stride = pages.length === 2 ? 920 : 635;
  try {
    expect(new Set(windows.map(window => window.id)).size, 'independent top-level browser windows').toBe(pages.length);
    for (const [i, window] of windows.entries()) {
      await window.cdp.send('Browser.setWindowBounds', { windowId: window.id, bounds: { windowState: 'normal' } });
      await window.cdp.send('Browser.setWindowBounds', { windowId: window.id, bounds: {
        left: 10 + i * stride, top: 20, width, height: 950,
      } });
    }
    await expect.poll(async () => {
      const bounds = await Promise.all(windows.map(async window => (await window.cdp.send('Browser.getWindowBounds', { windowId: window.id })).bounds));
      return bounds.every((current, i) => {
        const next = bounds[i + 1];
        return !next || (current.left !== undefined && current.width !== undefined && next.left !== undefined && current.left + current.width <= next.left);
      });
    }, { message: 'window bounds do not overlap', timeout: 10_000 }).toBe(true);
  } finally { await Promise.allSettled(windows.map(window => window.cdp.detach())); }
  await active.bringToFront();
  await expect.poll(async () => Promise.all(pages.map(page => page.evaluate(() => document.visibilityState))), { timeout: 10_000 })
    .toEqual(pages.map(() => 'visible'));
}

async function storageContains(page: Page, secrets: string[]) {
  // Disposable test profile only. Inspect values of actual persistent storage
  // after mounting. Do not create a database just to check for its absence.
  return page.evaluate(async secrets => {
    const contains = (value: unknown) => {
      const raw = JSON.stringify(value) ?? '';
      return secrets.some(secret => raw.includes(secret));
    };
    for (const storage of [localStorage, sessionStorage]) {
      for (let i = 0; i < storage.length; i++) {
        const name = storage.key(i)!;
        if (contains([name, storage.getItem(name)])) return true;
      }
    }
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(info.name!);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => resolve(open.result);
      });
      try {
        for (const store of Array.from(db.objectStoreNames)) {
          const rows = await new Promise<unknown[]>((resolve, reject) => {
            const req = db.transaction(store, 'readonly').objectStore(store).getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          if (contains(rows)) return true;
        }
      } finally { db.close(); }
    }
    return false;
  }, secrets);
}

async function probeDenied(page: Page, grant: Capability, original: string) {
  // Deliberate adversarial browser-network probes, not a mock; the synthetic
  // View grant must not authorize a write, history, discovery or Save Back.
  const result = await page.evaluate(async ({ id, token, original, apiOrigin }) => {
    const got: number[] = [];
    for (const [method, path] of [
      ['PUT', '/live/' + id], ['GET', '/live/' + id + '/history'],
      ['POST', '/live/' + id + '/revoke'], ['POST', '/live/' + id + '/reissue'],
      ['GET', '/live/by-original/' + original], ['PUT', '/account/docs/' + original],
    ]) {
      const res = await fetch(apiOrigin + '/api/v1' + path, {
        method, headers: { Authorization: 'Live ' + token, ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
        ...(method !== 'GET' ? { body: '{}' } : {}), cache: 'no-store', referrerPolicy: 'no-referrer', credentials: 'omit', redirect: 'error', mode: 'cors',
      });
      got.push(res.status);
    }
    return got;
  }, { id: grant.id, token: grant.token, original, apiOrigin: API_ORIGIN });
  expect(result.slice(0, 5)).toEqual([403, 404, 404, 404, 404]);
  expect([401, 403, 404]).toContain(result[5]);
}

async function audit(phase: 'owner' | 'edit' | 'view' | 'denied' | 'fresh-view' | 'embedded-owner', items: Observation[], capabilities: Capability[], recipient?: AuditRecipient) {
  let usedGrant = false;
  const violations = new Set<string>();
  for (const item of items) {
    const result = inspectLiveRequest({ ...item, headers: await auditedHeaders(item) }, {
      origin: ORIGIN, apiOrigin: API_ORIGIN, capabilities, recipient,
      plaintextMarkers: ['VERSION-ONE', 'VERSION-TWO', 'VERSION-THREE', 'PRIVATE-CONFLICT', TITLE],
    });
    usedGrant ||= result.usedGrant && !item.offlineDisconnected;
    const method = ['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS'].includes(item.method) ? item.method : 'other';
    const timing = item.offlineDisconnected ? 'disconnected' : item.startedOffline ? 'offline-unproven' : 'ordinary';
    for (const violation of result.violations) violations.add(phase + '/' + method + '/' + timing + ': ' + violation);
  }
  // Print only the invariant categories on failure, never observed URLs,
  // headers, plaintext or capability values.
  expect([...violations], 'network containment violations').toEqual([]);
  if (recipient) expect(usedGrant, 'actual recipient requests used the grant authorization header').toBe(true);
}

async function assertWireContainment() {
  // Independent actual HTTP evidence, including any traffic not delivered
  // to Playwright as a complete transmitted request. Only counts, never
  // request URLs, credentials, keys, cookies, headers or plaintext.
  const wire = await fetch(ORIGIN + '/__live-preview/wire-audit', { cache: 'no-store', redirect: 'error' });
  expect(wire.status).toBe(200);
  const wireReport = await wire.json() as { accepted: number; violations: number; reasons: string[] };
  expect(wireReport.accepted, 'actual API HTTP requests observed').toBeGreaterThan(0);
  expect(wireReport.reasons, 'actual API HTTP Origin/Cookie failure categories').toEqual([]);
  expect(wireReport.violations, 'actual API HTTP Origin/Cookie containment failures').toBe(0);
}

test('owner, anonymous edit/view, conflict recovery, history, revocation and Save Back on the real Worker', async ({ browser }) => {
  const contexts: BrowserContext[] = [];
  const fresh = async () => {
    const context = await browser.newContext({ baseURL: ORIGIN, serviceWorkers: 'block', viewport: null, storageState: welcomeStorage });
    contexts.push(context);
    await context.addInitScript(() => {
      const observed = window as unknown as { previewUncleanFetch: boolean };
      observed.previewUncleanFetch = false;
      const fetchOriginal = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (new URL(raw, location.href).pathname.startsWith('/api/v1/live/') && location.search === '?live=1' && location.hash !== '') observed.previewUncleanFetch = true;
        return fetchOriginal(input, init);
      };
    });
    return context;
  };
  try {
    const ownerContext = await fresh();
    await ownerContext.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
    const ownerRequests = observe(ownerContext);
    const owner = await ownerContext.newPage();
    await owner.goto('/editor.html');
    await expect(editor(owner)).toBeEnabled({ timeout: 20_000 });
    await openSettings(owner);
    await group(owner).getByRole('button', { name: 'Sign in', exact: true }).click();
    await finishSignIn(owner);
    const recovery = await setUp(owner);
    await closeSettings(owner);
    await owner.locator('#enabled').uncheck();
    await owner.locator('#draft-title').fill(TITLE);
    await editor(owner).fill(INITIAL);
    await owner.locator('#doc-menu-open').click();
    await owner.locator('#document-format').selectOption('markdown');
    await owner.locator('#doc-menu-open').click();
    await documentAction(owner, '#account-save');
    await expect(owner.locator('#status-line')).toContainText('Saved to your account, encrypted.');
    const originalPut = ownerRequests.find(r => r.method === 'PUT' && new URL(r.url).pathname.startsWith('/api/v1/account/docs/'));
    if (!originalPut) throw new Error('Original was not saved by the account editor');
    const original = new URL(originalPut.url).pathname.split('/').at(-1)!;

    await manage(owner);
    await controls(owner).getByLabel('Link permission').selectOption('edit');
    await controls(owner).getByRole('button', { name: 'Create link', exact: true }).click();
    await dialog(owner, 'Create Live Share link?').getByRole('button', { name: 'Create link', exact: true }).click();
    await expect(controls(owner).getByRole('status')).toContainText('Edit link created.');
    // Every action gives the focus back to the panel (#806): here to the button after Create, which can't be used again.
    await expect(controls(owner).getByRole('button', { name: 'Copy Edit link', exact: true })).toBeFocused();
    const handoff = controls(owner).getByRole('group', { name: 'Open the shared working copy' });
    await expect(handoff.getByRole('heading', { name: 'Next: edit the shared working copy' })).toBeVisible();
    await expect(handoff).toContainText('not the private original editor');
    await expect(handoff).toContainText('explicit Save Back');
    await expect(handoff).toContainText('may ask you to sign in again and requires its own unlock');
    const primaryEdit = handoff.getByRole('button', { name: 'Open owner Edit window', exact: true });
    await expect(primaryEdit).toBeEnabled();
    await expect(primaryEdit).toHaveClass('live-owner-primary');
    await primaryEdit.focus();
    await expect(primaryEdit).toBeFocused();
    await owner.keyboard.press('Tab');
    await expect(handoff.getByRole('button', { name: 'Open owner View window', exact: true })).toBeFocused();
    const grant = await copyLink(owner, 'Edit');

    const editContext = await fresh(), viewContext = await fresh();
    let editOffline = false;
    const editRequests = observe(editContext, () => editOffline), viewRequests = observe(viewContext);
    const edit = await editContext.newPage(), view = await viewContext.newPage();
    await openRecipient(edit, grant, 'edit');
    await openRecipient(view, grant, 'view');
    await expect(editor(edit)).toHaveValue(INITIAL);
    await expect(live(edit)).toContainText('Saved local edits publish automatically when connected. Publish now is optional');
    await expect(live(view)).toContainText('The shared text stays in memory unless you explicitly keep a local copy.');
    await expect(rendered(view)).toContainText('VERSION-ONE');
    expect(await view.evaluate(async () => (await indexedDB.databases()).some(db => db.name === 'typebridge')), 'passive View did not open ordinary IndexedDB').toBe(false);
    await expect(live(view).getByRole('button', { name: 'Publish now' })).toBeHidden();
    // Switching a View host to its ordinary Edit presentation cannot grant editing.
    await view.locator('#document-view-edit').click();
    await expect(editor(view)).toHaveJSProperty('readOnly', true);
    await view.locator('#document-view-preview').click();
    await expect(rendered(view)).toContainText('VERSION-ONE');
    await visibleWindows(edit, view);
    // Visible Edit -> Rendered automatic publication; no Publish now or
    // bringToFront(view) between typing and observing the rendered change.
    for (const page of [edit, view]) await page.evaluate(() => {
      const observed = window as unknown as { previewHiddenSinceWatch: boolean };
      observed.previewHiddenSinceWatch = document.visibilityState !== 'visible';
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') observed.previewHiddenSinceWatch = true;
      });
    });
    const began = Date.now();
    await editor(edit).fill(EDITED);
    await expect(rendered(view)).toContainText('VERSION-TWO', { timeout: 15_000 });
    const latency = Date.now() - began;
    console.log('Synthetic Edit → visible Rendered: ' + latency + ' ms (includes normal save/coalescing and rendering)');
    await expect(status(edit)).toContainText('Up to date');
    expect(await view.evaluate(() => document.visibilityState)).toBe('visible');
    expect(await edit.evaluate(() => document.visibilityState)).toBe('visible');
    for (const page of [edit, view]) {
      expect(await page.evaluate(() => (window as unknown as { previewHiddenSinceWatch: boolean }).previewHiddenSinceWatch)).toBe(false);
    }
    expect(writes(editRequests, grant.id)).toBe(1);
    const polled = heads(viewRequests, grant.id), downloaded = bodies(viewRequests, grant.id);
    await expect.poll(() => heads(viewRequests, grant.id), { timeout: 12_000 }).toBeGreaterThanOrEqual(polled + 2);
    expect(bodies(viewRequests, grant.id), 'unchanged heads do not fetch content').toBe(downloaded);
    expect(writes(viewRequests, grant.id)).toBe(0);

    // Presentation uses the same editor history and writable local mirror.
    await edit.locator('#document-view-preview').click();
    await expect(rendered(edit)).toContainText('VERSION-TWO');
    await edit.locator('#document-view-edit').click();
    await expect(editor(edit)).toHaveValue(EDITED);
    await expect(edit.locator('#undo')).toBeEnabled();
    // Ordinary editor Undo/Redo, not remote-history replacement buttons.
    await edit.locator('#undo').click();
    await expect(editor(edit)).toHaveValue(INITIAL);
    await expect(rendered(view)).toContainText('VERSION-ONE', { timeout: 15_000 });
    await edit.locator('#redo').click();
    await expect(editor(edit)).toHaveValue(EDITED);
    await expect(rendered(view)).toContainText('VERSION-TWO', { timeout: 15_000 });
    await expect(status(edit)).toContainText('Up to date');

    // Fresh independent owner window through the actual opener handshake.
    await owner.bringToFront();
    const popupPromise = owner.waitForEvent('popup');
    await primaryEdit.click();
    const working = await popupPromise;
    await expect(boot(working)).toContainText('Sign in to your owner account in this window.', { timeout: 25_000 });
    expect(await working.evaluate(() => window.opener === null && location.hash === '' && location.search === '?live=1')).toBe(true);
    await working.locator('#live-boot-status').getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(working.locator('html')).toHaveAttribute('data-live-owner-sign-in', '1');
    await expect(dialog(working, 'Sign in')).toBeVisible();
    await expect(editor(working)).toBeHidden(); // boot veil never reveals ordinary editor
    await finishSignIn(working);
    await expect(working.locator('html')).not.toHaveAttribute('data-live-owner-sign-in', '1');
    await expect(editor(working)).toBeHidden();
    await working.getByLabel('Recovery code', { exact: true }).fill(recovery);
    await working.getByRole('button', { name: 'Unlock with recovery code', exact: true }).click();
    await working.getByRole('button', { name: 'Open owner Edit — allow plaintext local recovery and automatic publishing', exact: true }).click();
    await expect(working.locator('html')).toHaveAttribute('data-live-mounted', '1', { timeout: 20_000 });
    await expect(editor(working)).toHaveValue(EDITED);
    await visibleWindows(working, edit, view);

    // One local unsent change, one different accepted remote change. Actual
    // context offline, no mocked Worker response or overwritten local delta.
    editOffline = true;
    await editContext.setOffline(true);
    await edit.bringToFront();
    await editor(edit).fill(LOCAL);
    await expect.poll(async () => (await readStoredDocs(edit)).some(row => row.text === LOCAL)).toBe(true);
    await working.bringToFront();
    await editor(working).fill(REMOTE);
    await expect(rendered(view)).toContainText('VERSION-THREE', { timeout: 15_000 });
    await expect(status(working)).toContainText('Up to date');
    await editContext.setOffline(false);
    editOffline = false;
    await edit.bringToFront();
    await expect(status(edit)).toContainText('A newer shared revision', { timeout: 35_000 });
    await expect(editor(edit)).toHaveValue(LOCAL);
    await expect(edit.locator('#undo')).toBeEnabled();
    await expect(live(edit).getByRole('button', { name: 'Publish now' })).toBeDisabled();
    await live(edit).getByRole('button', { name: 'Keep local copy and load latest', exact: true }).click();
    await expect(editor(edit)).toHaveValue(REMOTE, { timeout: 15_000 });
    await expect(live(edit)).toContainText('Local copy saved; latest shared revision loaded.');
    await expect.poll(async () => (await readStoredDocs(edit)).map(row => row.text).sort()).toEqual([LOCAL, REMOTE].sort());
    await expect(edit.locator('#undo')).toBeDisabled(); // remote baseline is not an undoable local edit
    const recoveryHasHistory = await edit.evaluate(expected => new Promise<boolean>((resolve, reject) => {
      const open = indexedDB.open('typebridge');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const req = db.transaction('documents', 'readonly').objectStore('documents').getAll();
        req.onerror = () => { db.close(); reject(req.error); };
        req.onsuccess = () => {
          const rows = req.result as { text: string; localLiveMirror?: true; history?: { current: string; undo: unknown[] } }[];
          db.close();
          resolve(rows.some(row => !row.localLiveMirror && row.text === expected && row.history?.current === expected && row.history.undo.length > 0));
        };
      };
    }), LOCAL);
    expect(recoveryHasHistory, 'ordinary recovery copy retains the local Undo history').toBe(true);
    await leaveAuditedOwnerWindow(working, ownerRequests);
    await visibleWindows(owner, edit, view);

    // Private original stayed independent. Read it through its account UI,
    // and rediscover the shared copy independently of the old panel session.
    await owner.bringToFront();
    await controls(owner).getByRole('button', { name: 'Close owner controls', exact: true }).click();
    await openOriginal(owner, INITIAL);
    await manage(owner);
    await controls(owner).getByRole('button', { name: 'Check shared state', exact: true }).click();
    await expect(controls(owner).getByRole('status')).toContainText('Shared revision 5.');
    await expect(controls(owner).getByRole('button', { name: 'Check shared state', exact: true })).toBeFocused();
    await controls(owner).getByRole('button', { name: 'Shared history…', exact: true }).click();
    const history = dialog(owner, 'History');
    await history.locator('input[name="history-version"][value="1"]').check();
    await expect(history.locator('.history-text')).toContainText('VERSION-ONE');
    await expect(history.getByRole('button', { name: 'Delete history…' })).toHaveCount(0);
    await history.getByRole('button', { name: 'Open as new document', exact: true }).click();
    await expect(controls(owner).getByRole('status')).toContainText('Version saved as a separate recovery document.');
    await expect(controls(owner).getByRole('button', { name: 'Shared history…', exact: true })).toBeFocused();

    // Original still requires explicit Save Back, even after history recovery.
    await controls(owner).getByRole('button', { name: 'Save Back to original…', exact: true }).click();
    const saveBack = dialog(owner, 'Save reviewed shared revision back?');
    await expect(saveBack).toContainText('published shared revision 5');
    await saveBack.getByRole('button', { name: 'Save Back', exact: true }).click();
    await expect(controls(owner).getByRole('status')).toContainText('Original saved as revision 2.');
    await expect(controls(owner).getByRole('button', { name: 'Save Back to original…', exact: true })).toBeFocused();

    // Revoke affects all current guest windows; downloaded content remains.
    await controls(owner).getByRole('button', { name: 'Revoke access for everyone', exact: true }).click();
    await dialog(owner, 'Revoke all access?').getByRole('button', { name: 'Revoke access', exact: true }).click();
    await expect(controls(owner).getByRole('status')).toContainText('Link revoked for everyone.');
    await expect(controls(owner).getByRole('button', { name: 'Revoke access for everyone', exact: true })).toBeFocused();
    await expect(status(edit)).toContainText('Shared access ended.', { timeout: 15_000 });
    await expect(status(view)).toContainText('Shared access ended.', { timeout: 15_000 });
    await expect(editor(edit)).toHaveValue(REMOTE);
    await expect(rendered(view)).toContainText('VERSION-THREE');
    await expect(editor(edit)).toHaveJSProperty('readOnly', true);
    await expect(live(edit).getByRole('button', { name: 'Publish now' })).toBeDisabled();

    await controls(owner).getByLabel('Link permission').selectOption('view');
    await controls(owner).getByRole('button', { name: 'Reissue / change permission', exact: true }).click();
    await dialog(owner, 'Replace Live Share link?').getByRole('button', { name: 'Reissue link', exact: true }).click();
    await expect(controls(owner).getByRole('status')).toContainText('View link created.');
    await expect(controls(owner).getByRole('button', { name: 'Reissue / change permission', exact: true })).toBeFocused();
    await expect(primaryEdit).not.toHaveClass('live-owner-primary');
    const freshGrant = await copyLink(owner, 'View');
    expect(freshGrant.id === grant.id && Number(freshGrant.epoch) > Number(grant.epoch) && freshGrant.key !== grant.key && freshGrant.token !== grant.token).toBe(true);

    const deniedContext = await fresh(), deniedRequests = observe(deniedContext);
    const denied = await deniedContext.newPage();
    await navigateCapability(denied, grant);
    await expect(boot(denied)).toContainText('Shared access ended or this link is not authorized.', { timeout: 20_000 });
    await expect(denied.locator('html')).not.toHaveAttribute('data-live-mounted', '1');

    const freshViewContext = await fresh(), freshRequests = observe(freshViewContext);
    const freshView = await freshViewContext.newPage();
    await openRecipient(freshView, freshGrant, 'view', true);
    await expect(rendered(freshView)).toContainText('VERSION-THREE');
    await expect(live(freshView).getByRole('button', { name: 'Publish now' })).toBeHidden();
    expect(await freshView.evaluate(async () => (await indexedDB.databases()).some(db => db.name === 'typebridge'))).toBe(false);

    // Audit before the deliberate unauthorized owner-route probes. Actual
    // guest app traffic must contain only the scoped Live authorization.
    const grants = [grant, freshGrant];
    await assertWireContainment();
    await audit('owner', ownerRequests, grants);
    await audit('edit', editRequests, grants, { grant, mayWrite: true });
    await audit('view', viewRequests, grants, { grant, mayWrite: false });
    await audit('denied', deniedRequests, grants, { grant, mayWrite: false });
    await audit('fresh-view', freshRequests, grants, { grant: freshGrant, mayWrite: false });
    const secrets = grants.flatMap(g => [g.token, g.key]);
    for (const page of [owner, edit, view, denied, freshView]) {
      expect(await storageContains(page, secrets), 'no capability in Web Storage or IndexedDB').toBe(false);
    }
    await probeDenied(freshView, freshGrant, original);
    await freshView.reload();
    await expect(boot(freshView)).toContainText('missing its access information');
    await expect(freshView.locator('html')).not.toHaveAttribute('data-live-mounted', '1');
    await expect(freshView.locator('html')).not.toHaveAttribute('data-live-owner-sign-in', '1');
    await expect(editor(freshView)).toBeHidden();

    await owner.bringToFront();
    await controls(owner).getByRole('button', { name: 'Close owner controls', exact: true }).click();
    await openOriginal(owner, REMOTE);
    // The normal site root hosts editor iframes. Authenticate a fresh page,
    // select the account original in the child, and verify the real owner
    // panel is in the Settings-owning parent (not a key-bearing child shim).
    const hostContext = await fresh(), hostRequests = observe(hostContext);
    const host = await hostContext.newPage();
    await host.goto('/');
    await host.bringToFront();
    // The host's HTML has a clickable Settings button before entry.ts's
    // dynamic import installs its handler. Wait for the real account group:
    // installHostSettings binds that handler before importing Account.
    // This is a cold host-navigation readiness condition, not a click retry.
    await expect(group(host).locator('#account-summary')).toHaveText('Not signed in.', { timeout: 20_000 });
    await expect.poll(() => host.evaluate(() => document.visibilityState === 'visible' && document.hasFocus()), {
      message: 'fresh host is the visible focused top-level page', timeout: 10_000,
    }).toBe(true);
    await openSettings(host);
    await expect(host.locator('#settings-open')).toHaveAttribute('aria-expanded', 'true');
    await group(host).getByRole('button', { name: 'Sign in', exact: true }).click();
    await finishSignIn(host);
    await unlockWithCode(host, recovery);
    // The opt-in production picker is itself a separate dynamic import.
    // Check only its nonsecret readiness signal, never account/key material.
    await expect.poll(() => host.evaluate(() => {
      const api = window as unknown as { __typebridgeLiveShare?: () => { enabled(): boolean } };
      return api.__typebridgeLiveShare?.()?.enabled() === true;
    }), { message: 'real host Live Share picker ready for the unlocked account', timeout: 20_000 }).toBe(true);
    await closeSettings(host);
    const frame = host.frameLocator('iframe.host-editor').first();
    await expect(frame.locator('#editor')).toBeEnabled();
    await frame.locator('#doc-menu-open').click();
    await frame.locator('#account-open').click();
    await frame.getByRole('dialog', { name: 'Open from account' }).getByRole('button', { name: 'Manage Live Share for “' + TITLE + '”' }).click();
    await expect(controls(host)).toBeVisible({ timeout: 20_000 });
    await expect(frame.locator('section[aria-label="Owner Live Share"]')).toHaveCount(0);
    await controls(host).getByRole('button', { name: 'Check shared state', exact: true }).click();
    await expect(controls(host).getByRole('status')).toContainText('Shared revision');
    await controls(host).getByRole('button', { name: 'Close owner controls', exact: true }).click();
    await expect(controls(host)).toHaveCount(0);
    await leaveAuditedOwnerWindow(host, hostRequests);
    await audit('embedded-owner', hostRequests, grants);

    // Only the explicit Save Back issued a second private-document PUT.
    expect(ownerRequests.filter(r => r.method === 'PUT' && new URL(r.url).pathname === '/api/v1/account/docs/' + original)).toHaveLength(2);
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
  }
  await assertWireContainment();
});
