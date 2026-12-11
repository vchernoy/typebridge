import { expect, test, type Page } from '@playwright/test';
import { documentAction, openDocuments, openSettings, setPrivateSession, currentDocumentId, pickDocumentRow } from './settings-helpers';
async function ready(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-role', 'editor');
  await expect(page.locator('#editor')).toBeEnabled();
}
async function stored(page: Page) {
  return page.evaluate(() => new Promise<{ rows: Array<{ id: string; text: string }>; all: string; stores: Record<string, unknown[]> }>((resolve, reject) => {
    const open = indexedDB.open('typebridge');
    open.onupgradeneeded = () => open.transaction!.abort();
    const metadata = () => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } });
    open.onerror = () => { if (open.error?.name === 'AbortError') resolve({ rows: [], all: metadata(), stores: {} }); else reject(open.error); };
    open.onsuccess = () => {
      const db = open.result, names = [...db.objectStoreNames];
      if (!names.length) { db.close(); resolve({ rows: [], all: metadata(), stores: {} }); return; }
      const tx = db.transaction(names), requests = names.map(name => tx.objectStore(name).getAll());
      tx.oncomplete = () => {
        const result = Object.fromEntries(names.map((name, i) => [name, requests[i].result]));
        db.close(); resolve({ rows: result.documents ?? [], all: JSON.stringify(result) + metadata(), stores: result });
      };
      tx.onerror = () => reject(tx.error);
    };
  }));
}
async function save(page: Page, text: string) {
  await page.locator('#editor').fill(text); await expect(page.locator('#save-indicator')).toHaveText('Saved');
  return currentDocumentId(page);
}
async function clearAll(page: Page, accept = true) {
  await openSettings(page); await page.locator('#clear-local-data').click();
  const dialog = page.getByRole('dialog', { name: 'Clear local data?' }); await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('cannot be undone');
  await dialog.getByRole('button', { name: accept ? 'Clear local data' : 'Cancel', exact: true }).click();
}

test('clear-all removes content across tabs, preserves settings, and empties every live document', async ({ page, context }) => {
  page.on('dialog', dialog => dialog.accept());
  await page.goto('/editor.html'); await ready(page);
  const id = await save(page, 'CLEAR CANARY saved body');
  const other = await context.newPage(); await other.goto(`/editor.html?doc=${id}`);
  await expect(other.locator('#editor')).toHaveValue('CLEAR CANARY saved body');
  await page.evaluate(() => { localStorage.setItem('typebridge.editor.tabIndent.v1', 'off'); localStorage.setItem('typebridge.find.matchCase.v1', 'on'); });
  const viewer = await context.newPage(); await viewer.goto(`/editor.html?doc=${id}&mode=view`);
  await expect(viewer.locator('#editor')).toHaveValue('CLEAR CANARY saved body');
  await setPrivateSession(page, true);
  await page.locator('#editor').fill('CLEAR CANARY private body');
  await page.locator('#draft-title').fill('CLEAR CANARY private title');
  await page.locator('#find-open').click();
  await page.locator('#find-text').fill('CLEAR CANARY find');
  await page.locator('#replace-text').fill('CLEAR CANARY replacement');
  await clearAll(page, false); expect((await stored(page)).rows).toHaveLength(1);
  await clearAll(page);
  await expect(page.getByText('All local data was cleared', { exact: true })).toBeVisible();
  await expect(other.getByText('Storage was cleared in another tab', { exact: true })).toBeVisible();
  await expect(page.locator('#editor')).toHaveValue('');
  await expect(page.locator('#undo')).toBeDisabled();
  await expect(page.locator('#draft-title')).not.toHaveValue(/CANARY/);
  await expect(page.locator('#find-text')).toHaveValue('');
  await expect(page.locator('#replace-text')).toHaveValue('');
  await expect(other.locator('#editor')).toHaveValue('');
  await expect(other.locator('#undo')).toBeDisabled();
  await expect(viewer.locator('#editor')).toHaveValue('');
  await expect(viewer.locator('#draft-title')).toHaveValue('');
  await expect(viewer.getByText('Storage was cleared in another tab', { exact: true }).first()).toBeVisible();
  expect((await stored(page)).all).not.toContain('CLEAR CANARY');
  expect((await stored(other)).all).not.toContain(id);
  expect(await page.evaluate(() => localStorage.getItem('typebridge.autosave.v1'))).toBe('off');
  expect(await page.evaluate(() => localStorage.getItem('typebridge.editor.tabIndent.v1'))).toBe('off');
  expect(await page.evaluate(() => localStorage.getItem('typebridge.find.matchCase.v1'))).toBe('on');
  await page.locator('#editor').fill('AFTER CLEAR CANARY');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect((await stored(page)).all).not.toContain('CANARY');
  await page.reload(); await ready(page); await expect(page.locator('#editor')).toHaveValue('');
  expect((await stored(page)).rows).toEqual([]);
});

test('clear one document preserves other documents, keeps live text private, and clears other-tab backups', async ({ page, context }) => {
  await page.goto('/editor.html'); await ready(page); const id = await save(page, 'CLEAR CANARY document');
  const observer = await context.newPage(); await observer.goto(`/editor.html?doc=${id}`);
  await expect(observer.locator('#editor')).toHaveValue('CLEAR CANARY document');
  await observer.evaluate(id => sessionStorage.setItem('typebridge.pendingDraft.v1', JSON.stringify({ id, text: 'CLEAR CANARY backup' })), id);
  const second = await context.newPage(); await second.goto('/editor.html');
  await expect(second.locator('#editor')).toBeEnabled(); await documentAction(second, '#new-draft');
  await expect(second.locator('html')).toHaveAttribute('data-role', 'editor');
  await save(second, 'Other saved document');
  await documentAction(page, '#clear-document-data');
  const dialog = page.getByRole('dialog', { name: 'Clear this document’s saved data?' });
  await expect(dialog).toContainText('cannot be undone'); await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await stored(page)).rows).toHaveLength(2);
  await documentAction(page, '#clear-document-data');
  await dialog.getByRole('button', { name: 'Clear saved data', exact: true }).click();
  await expect(observer.locator('#deleted-bar')).toBeVisible();
  await expect(observer.locator('#editor')).toHaveValue('CLEAR CANARY document');
  await expect(observer.locator('#editor')).toHaveJSProperty('readOnly', true);
  await expect(page.locator('#editor')).toHaveJSProperty('readOnly', false);
  await expect(page.locator('#editor')).toHaveValue('CLEAR CANARY document');
  await expect(page.locator('#autosave')).not.toBeChecked();
  await expect.poll(async () => (await stored(page)).rows.length).toBe(1);
  expect((await stored(page)).rows[0].text).toBe('Other saved document');
  expect((await stored(page)).all).not.toContain('CLEAR CANARY');
  expect((await stored(observer)).all).not.toContain('CLEAR CANARY');
  await openDocuments(second); expect(await second.locator('#drafts').textContent()).not.toContain('CLEAR CANARY');
});

test('clear-all failure is reported without pretending the saved data was removed', async ({ page }) => {
  await page.goto('/editor.html'); await ready(page); await save(page, 'Retained after failed clear');
  await page.evaluate(() => { Object.defineProperty(IDBFactory.prototype, 'deleteDatabase', { configurable: true, value: () => { throw new DOMException('Blocked', 'SecurityError'); } }); });
  await clearAll(page);
  await expect(page.getByText('Some local data could not be cleared.', { exact: false }).first()).toBeVisible();
  expect((await stored(page)).rows).toHaveLength(1);
  await expect(page.locator('#editor')).toHaveValue('Retained after failed clear');
});

for (const clearSource of ['host', 'tab'] as const) test(`host and two tabs reload after clearing two host windows; notices are one-shot and saving resumes (${clearSource})`, async ({ page, context }) => {
  await page.goto('/');
  const frame = page.frameLocator('.host-window[data-window-id="main"] iframe');
  await expect(frame.locator('#editor')).toBeEnabled();
  await frame.locator('#editor').fill('CLEAR CANARY host'); await expect(frame.locator('#save-indicator')).toHaveText('Saved');
  const id = await currentDocumentId(frame);
  await page.getByRole('button', { name: 'New window', exact: true }).click();
  await expect(page.locator('iframe.host-editor')).toHaveCount(2);
  const second = page.frameLocator('.host-window[data-window-id="w2"] iframe');
  await expect(second.locator('#editor')).toBeEnabled();
  await second.locator('#editor').fill('CLEAR CANARY second'); await expect(second.locator('#save-indicator')).toHaveText('Saved');
  const originalMain = await frame.locator('html').getAttribute('data-instance-id');
  const originalSecond = await second.locator('html').getAttribute('data-instance-id');
  await page.evaluate(() => { (window as unknown as { oldHost?: boolean }).oldHost = true; });
  const tabs = await Promise.all([context.newPage(), context.newPage()]);
  for (const tab of tabs) { await tab.goto(`/editor.html?doc=${id}`); await expect(tab.locator('#editor')).toHaveValue('CLEAR CANARY host'); }
  const before = await Promise.all(tabs.map(tab => tab.locator('html').getAttribute('data-instance-id')));
  await clearAll(clearSource === 'host' ? page : tabs[0]);
  await expect(frame.getByText('Storage was cleared in another tab', { exact: true })).toBeVisible();
  await expect(page.locator('iframe.host-editor')).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as { oldHost?: boolean }).oldHost)).toBeUndefined();
  await expect(frame.locator('html')).not.toHaveAttribute('data-instance-id', originalMain!);
  await expect(page.locator('#host-notice').getByText(clearSource === 'host' ? 'All local data was cleared' : 'Storage was cleared in another tab', { exact: true })).toBeVisible();
  await expect(frame.locator('#editor')).toHaveValue('');
  expect((await stored(page)).all).not.toContain('CLEAR CANARY');
  expect((await stored(page)).all).not.toContain(id);
  await frame.locator('#editor').fill('Fresh host text');
  await expect(frame.locator('#save-indicator')).toHaveText('Saved');
  for (const [i, tab] of tabs.entries()) {
    await ready(tab); await expect(tab.locator('html')).not.toHaveAttribute('data-instance-id', before[i]!);
    await expect(tab.getByText(clearSource === 'tab' && i === 0 ? 'All local data was cleared' : 'Storage was cleared in another tab', { exact: true })).toBeVisible();
    expect(await tab.evaluate(() => sessionStorage.getItem('typebridge.clearedNotice.v1'))).toBeNull();
    await save(tab, 'Fresh tab ' + i);
  }
  await page.getByRole('button', { name: 'New window', exact: true }).click();
  await expect(second.locator('html')).not.toHaveAttribute('data-instance-id', originalSecond!);
  await expect(second.locator('#editor')).toBeEnabled(); await second.locator('#editor').fill('Fresh second window');
  await expect(second.locator('#save-indicator')).toHaveText('Saved');
  expect((await stored(page)).all).not.toContain('CANARY');
  expect(await page.evaluate(() => sessionStorage.getItem('typebridge.clearedNotice.v1'))).toBeNull();
  await tabs[0].reload(); await ready(tabs[0]);
  await expect(tabs[0].getByText('Storage was cleared in another tab', { exact: true })).toHaveCount(0);
  await expect(tabs[0].getByText('All local data was cleared', { exact: true })).toHaveCount(0);
  await page.reload(); await expect(frame.locator('#editor')).toBeEnabled();
  await expect(page.getByText('All local data was cleared', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Storage was cleared in another tab', { exact: true })).toHaveCount(0);
  await expect(frame.getByText('Storage was cleared in another tab', { exact: true })).toHaveCount(0);
});

test('an already-started save cannot restore data or backups after clear-all', async ({ page }) => {
  await page.goto('/editor.html'); await ready(page); const id = await save(page, 'Before held clear');
  await page.evaluate(() => {
    const win = window as unknown as { clearHeld: boolean; releaseClear: () => void };
    const put = IDBObjectStore.prototype.put; let intercepted = false;
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
      const req = put.apply(this, args);
      if (this.name === 'documents' && !intercepted) {
        intercepted = true; let hold = true; win.releaseClear = () => { hold = false; };
        req.addEventListener('success', () => {
          win.clearHeld = true;
          const keepAlive = (): void => { if (hold) this.get(id).addEventListener('success', keepAlive); };
          const id = (args[0] as { id: string }).id;
          keepAlive();
        });
      }
      return req;
    };
  });
  await page.locator('#editor').fill('CLEAR CANARY in flight');
  await expect.poll(() => page.evaluate(() => (window as unknown as { clearHeld: boolean }).clearHeld)).toBe(true);
  await clearAll(page);
  await expect(page.getByText('Storage is being cleared.', { exact: true })).toBeVisible();
  await page.locator('#settings-close').click();
  await page.locator('#editor').fill('AFTER CLEAR CANARY');
  await page.evaluate(() => (window as unknown as { releaseClear: () => void }).releaseClear());
  await expect(page.getByText('All local data was cleared', { exact: true })).toBeVisible();
  expect((await stored(page)).all).not.toContain(id);
  expect((await stored(page)).all).not.toContain('CANARY');
  await expect(page.locator('#editor')).toHaveValue('');
  await expect(page.locator('#undo')).toBeDisabled();
  await page.locator('#editor').fill('Fresh document after clear');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  expect((await stored(page)).all).not.toContain('CANARY');
  await expect(page.locator('#autosave')).toBeChecked();
  await expect(page.locator('#autosave')).toBeEnabled();
});

test('cleared host document IDs stay absent from layout; an explicit new save uses a fresh identity', async ({ page }) => {
  await page.goto('/');
  const frame = page.frameLocator('.host-window[data-window-id="main"] iframe');
  await expect(frame.locator('#editor')).toBeEnabled();
  await frame.locator('#editor').fill('Kept text'); await expect(frame.locator('#save-indicator')).toHaveText('Saved');
  const erasedId = await currentDocumentId(frame);
  await frame.locator('#doc-menu-open').click(); await frame.locator('#clear-document-data').click();
  await frame.getByRole('dialog', { name: 'Clear this document’s saved data?' }).getByRole('button', { name: 'Clear saved data', exact: true }).click();
  await expect(frame.locator('#editor')).toHaveValue('Kept text');
  await expect.poll(() => currentDocumentId(frame)).not.toBe(erasedId);
  const freshId = await currentDocumentId(frame);
  await page.getByRole('button', { name: 'Tile side by side' }).click();
  expect((await stored(page)).all).not.toContain(erasedId);
  await frame.locator('#autosave').check(); await expect(frame.locator('#save-indicator')).toHaveText('Saved');
  expect((await stored(page)).rows).toEqual([expect.objectContaining({ id: freshId, text: 'Kept text' })]);
  await expect.poll(() => page.evaluate(id => localStorage.getItem('typebridge.host.windows.v1')?.includes(id) ?? false, freshId)).toBe(true);
});


test('document clear drains a delayed queued append before deleting its content', async ({ page }) => {
  await page.goto('/editor.html'); await ready(page);
  const id = await save(page, 'Before delayed append');
  await page.evaluate(() => {
    const win = window as unknown as { __typebridgeDelayChangeAppendMs: number; appendFinished: boolean; deletedBeforeAppend: boolean };
    win.__typebridgeDelayChangeAppendMs = 1200; win.appendFinished = false;
    const put = IDBObjectStore.prototype.put, remove = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
      const request = put.apply(this, args);
      if (this.name === 'changes') this.transaction.addEventListener('complete', () => { win.appendFinished = true; });
      return request;
    };
    IDBObjectStore.prototype.delete = function (...args: Parameters<IDBObjectStore['delete']>) {
      if (this.name === 'documents') win.deletedBeforeAppend = !win.appendFinished;
      return remove.apply(this, args);
    };
  });
  await page.locator('#editor').fill('CLEAR CANARY delayed append');
  await documentAction(page, '#clear-document-data');
  await page.getByRole('dialog', { name: 'Clear this document’s saved data?' }).getByRole('button', { name: 'Clear saved data', exact: true }).click();
  await expect.poll(() => currentDocumentId(page)).not.toBe(id);
  expect(await page.evaluate(() => (window as unknown as { deletedBeforeAppend: boolean }).deletedBeforeAppend)).toBe(false);
  expect((await stored(page)).rows).toEqual([]);
  expect((await stored(page)).all).not.toContain('CANARY');
  await expect(page.locator('#editor')).toHaveValue('CLEAR CANARY delayed append');
  await expect(page.locator('#editor')).toHaveJSProperty('readOnly', false);
  await expect(page.locator('#autosave')).not.toBeChecked();
});

test('a throwing content metadata key reports incomplete erasure in every tab', async ({ page, context }) => {
  await page.goto('/editor.html'); await ready(page); const id = await save(page, 'Saved before partial clear');
  const other = await context.newPage(); await other.goto(`/editor.html?doc=${id}`); await expect(other.locator('#editor')).toHaveValue('Saved before partial clear');
  const before = await page.locator('html').getAttribute('data-instance-id');
  const otherBefore = await other.locator('html').getAttribute('data-instance-id');
  await page.evaluate(() => {
    localStorage.setItem('typebridge.recovery.v1.throwing', 'CLEAR CANARY retained metadata');
    const remove = Storage.prototype.removeItem;
    (window as unknown as { restoreStorageRemoval: () => void }).restoreStorageRemoval = () => { Storage.prototype.removeItem = remove; };
    Storage.prototype.removeItem = function (key: string) {
      if (key === 'typebridge.recovery.v1.throwing') throw new DOMException('Denied', 'SecurityError');
      remove.call(this, key);
    };
  });
  await clearAll(page);
  await expect(page.getByText('Some local data could not be cleared.', { exact: false }).first()).toBeVisible();
  await expect(other.locator('[role=alert]').filter({ hasText: 'Some local data could not be cleared.' })).toBeVisible();
  await expect(page.getByText('All local data was cleared', { exact: true })).toHaveCount(0);
  await expect(other.getByText('Storage was cleared in another tab', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('typebridge.recovery.v1.throwing'))).toContain('CANARY');
  await expect(page.locator('html')).toHaveAttribute('data-instance-id', before!);
  await expect(other.locator('html')).toHaveAttribute('data-instance-id', otherBefore!);
  await page.evaluate(() => (window as unknown as { restoreStorageRemoval: () => void }).restoreStorageRemoval());
  await clearAll(page);
  await expect(page.locator('html')).not.toHaveAttribute('data-instance-id', before!);
  await expect(other.locator('html')).not.toHaveAttribute('data-instance-id', otherBefore!);
  await expect(page.getByText('All local data was cleared', { exact: true })).toBeVisible();
  await expect(other.getByText('Storage was cleared in another tab', { exact: true })).toBeVisible();
  expect((await stored(page)).all).not.toContain('CANARY');
  await save(page, 'Fresh after retry');
});

test('global clear cancels a switch that is waiting to acquire an erased target', async ({ page, context }) => {
  await page.goto('/editor.html'); await ready(page); await save(page, 'Current clear initiator');
  const seed = await context.newPage(); await seed.goto('/editor.html'); await expect(seed.locator('#editor')).toBeEnabled();
  await documentAction(seed, '#new-draft');
  const target = await save(seed, 'CLEAR CANARY switched target'); await seed.close();
  const other = await context.newPage(); await other.goto('/editor.html'); await expect(other.locator('#editor')).toBeEnabled();
  await documentAction(other, '#new-draft');
  await ready(other);
  await other.evaluate(() => { (window as unknown as { __typebridgeDelayAcquireMs: number }).__typebridgeDelayAcquireMs = 1500; });
  await openDocuments(other); await pickDocumentRow(other, target);
  await expect(other.locator('#editor')).toHaveJSProperty('readOnly', true);
  await clearAll(page);
  await expect(other.getByText('Storage was cleared in another tab', { exact: true })).toBeVisible();
  // Cover the deliberately delayed acquire and its stale completion, not only the initial reset.
  await expect(other.locator('#editor')).toBeEnabled();
  await expect(other.locator('#editor')).toHaveValue('');
  await expect(other.locator('#draft-title')).not.toHaveValue(/CANARY/);
  await expect(other.locator('#editor')).toHaveJSProperty('readOnly', false);
  expect((await stored(other)).all).not.toContain('CANARY');
  await other.locator('#editor').fill('Fresh after cancelled switch');
  await expect(other.locator('#save-indicator')).toHaveText('Saved');
  expect((await stored(other)).all).not.toContain('CANARY');
});

test('per-document clear propagates a matching recovery backup removal failure', async ({ page, context }) => {
  await page.goto('/editor.html'); await ready(page); const id = await save(page, 'Document before partial clear');
  const other = await context.newPage(); await other.goto(`/editor.html?doc=${id}`);
  await expect(other.locator('#editor')).toHaveValue('Document before partial clear');
  const key = `typebridge.recovery.v1.blocked.${id}`;
  await page.evaluate(({ id, key }) => {
    localStorage.setItem(key, JSON.stringify({ token: 't', tab: 'blocked', documentId: id, revision: 1,
      timestamp: Date.now(), title: 'Recovery', text: 'CLEAR CANARY retained document backup' }));
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (name: string) {
      if (name === key) throw new DOMException('Denied', 'SecurityError');
      remove.call(this, name);
    };
  }, { id, key });
  await documentAction(page, '#clear-document-data');
  await page.getByRole('dialog', { name: 'Clear this document’s saved data?' }).getByRole('button', { name: 'Clear saved data', exact: true }).click();
  await expect(other.locator('[role=alert]').filter({ hasText: 'Some local data could not be cleared.' })).toBeVisible();
  await expect(page.locator('[role=alert]').filter({ hasText: 'Some local data could not be cleared.' })).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toContain('CANARY');
  expect((await stored(page)).rows).toEqual([]);
  await expect(page.locator('#editor')).toHaveJSProperty('readOnly', false);
});

test('global clear cancels startup waiting for its initial ownership acquisition', async ({ page, context }) => {
  await page.goto('/editor.html'); await ready(page); const id = await save(page, 'CLEAR CANARY startup target');
  const other = await context.newPage();
  await other.addInitScript(() => {
    const win = window as unknown as { __typebridgeDelayAcquireMs: number; bootAcquireWaiting: boolean; oldBootTimerFinished: boolean; releaseFreshAcquire?: () => void };
    if (!sessionStorage.getItem('typebridge.clearedNotice.v1')) win.__typebridgeDelayAcquireMs = 1500;
    const timers = window as unknown as { setTimeout: (callback: TimerHandler, delay?: number, ...args: unknown[]) => number };
    const schedule = timers.setTimeout;
    let acquisitions = 0;
    timers.setTimeout = function (callback: TimerHandler, delay?: number, ...args: unknown[]) {
      if (!win.__typebridgeDelayAcquireMs || delay !== 1500 || typeof callback !== 'function') return schedule.call(window, callback, delay, ...args);
      win.bootAcquireWaiting = true;
      if (++acquisitions > 1) { win.releaseFreshAcquire = () => callback(...args); return 0; }
      return schedule.call(window, () => { callback(...args); win.oldBootTimerFinished = true; }, delay);
    };
  });
  await other.goto(`/editor.html?doc=${id}`);
  await expect.poll(() => other.evaluate(() => (window as unknown as { bootAcquireWaiting: boolean }).bootAcquireWaiting)).toBe(true);
  await clearAll(page);
  await expect(other.getByText('Storage was cleared in another tab', { exact: true })).toBeVisible();
  // The old acquisition/callback is discarded by navigation, not completed in this page.
  await expect.poll(() => other.evaluate(() => (window as unknown as { bootAcquireWaiting?: boolean }).bootAcquireWaiting)).toBeUndefined();
  await expect(other.locator('#editor')).toBeEnabled();
  await expect(other.locator('#editor')).toHaveValue('');
  await expect(other.locator('#editor')).toHaveJSProperty('readOnly', false);
  expect((await stored(other)).all).not.toContain('CANARY');
  await other.locator('#editor').fill('Fresh after invalidated startup');
  await expect(other.locator('#save-indicator')).toHaveText('Saved');
  expect((await stored(other)).all).not.toContain('CANARY');
});

test('a pending emergency Recover cannot recreate erased content in the replacement database', async ({ page, context }) => {
  await page.goto('/editor.html'); await ready(page);
  await page.evaluate(() => localStorage.setItem('typebridge.recovery.v1.closed.erased', JSON.stringify({
    token: 'clear-pending-recovery', tab: 'closed', documentId: 'erased', revision: 1, timestamp: Date.now(),
    title: 'CLEAR CANARY recovery title', text: 'CLEAR CANARY emergency body',
  })));
  await page.reload(); await ready(page);
  const recover = page.getByRole('button', { name: /^Recover CLEAR CANARY recovery title/ });
  await expect(recover).toBeVisible();
  const clearing = await context.newPage(); await clearing.goto('/editor.html'); await expect(clearing.locator('#editor')).toBeEnabled();
  await page.evaluate(() => {
    const query = navigator.locks.query.bind(navigator.locks);
    const win = window as unknown as { recoveryOwnerWaiting: boolean; releaseRecoveryOwner: () => Promise<void> };
    let hold = true;
    navigator.locks.query = () => {
      if (!hold) return query(); hold = false; win.recoveryOwnerWaiting = true;
      return new Promise(resolve => { win.releaseRecoveryOwner = async () => {
        resolve(await query()); await new Promise(done => setTimeout(done, 0));
      }; });
    };
  });
  await recover.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { recoveryOwnerWaiting: boolean }).recoveryOwnerWaiting)).toBe(true);
  await clearAll(clearing);
  await expect(page.getByText('Storage was cleared in another tab', { exact: true })).toBeVisible();
  await expect(page.locator('#autosave')).toBeEnabled();
  expect(await page.evaluate(() => typeof (window as unknown as { releaseRecoveryOwner?: () => Promise<void> }).releaseRecoveryOwner)).toBe('undefined');
  const data = await stored(page);
  expect(data.rows).toEqual([]);
  expect(data.stores.changes).toEqual([]); expect(data.stores.editOwnership).toEqual([]);
  expect(data.all).not.toContain('CANARY');
  expect(data.all).not.toContain('recovery-clear-pending-recovery');
  await expect(page.locator('#editor')).toHaveValue('');
});


test('two global clears in a row each reload into a fresh editable document', async ({ page }) => {
  await page.goto('/editor.html'); await ready(page);
  for (let i = 0; i < 2; i++) {
    const id = await save(page, 'CLEAR CANARY round ' + i);
    const instance = await page.locator('html').getAttribute('data-instance-id');
    await clearAll(page);
    await ready(page);
    await expect(page.locator('html')).not.toHaveAttribute('data-instance-id', instance!);
    await expect(page.getByText('All local data was cleared', { exact: true })).toBeVisible();
    await expect(page.locator('#editor')).toHaveValue('');
    await expect(page.locator('#editor')).toHaveJSProperty('readOnly', false);
    const data = await stored(page); expect(data.all).not.toContain('CANARY'); expect(data.all).not.toContain(id);
    expect(data.stores.documents).toEqual([]); expect(data.stores.changes).toEqual([]); expect(data.stores.editOwnership).toEqual([]);
  }
  await save(page, 'Fresh after two clears');
});

test('late old hosts cannot restore erased layout or sweep fresh failed-save recovery', async ({ page, context }) => {
  await page.addInitScript(() => {
    const dispatch = window.dispatchEvent.bind(window);
    let held: Event | undefined;
    window.dispatchEvent = event => {
      if (event.type === 'typebridge-storage-cleared' && !(event as CustomEvent).detail?.failed) { held = event; return true; }
      return dispatch(event);
    };
    (window as unknown as { releaseClear: () => void }).releaseClear = () => { if (held) dispatch(held); };
  });
  await page.goto('/');
  await expect(page.frameLocator('.host-window[data-window-id="main"] iframe').locator('#editor')).toBeEnabled();
  await page.getByRole('button', { name: 'New window', exact: true }).click();
  await expect(page.locator('iframe.host-editor')).toHaveCount(2);
  const source = await context.newPage(); await source.goto('/editor.html'); await ready(source);
  await clearAll(source);
  await expect(source.getByText('All local data was cleared', { exact: true })).toBeVisible();
  // Force the real old manager's unload persist before delivering its clear notification.
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect(await source.evaluate(() => localStorage.getItem('typebridge.host.windows.v1'))).toBeNull();
  const fresh = await context.newPage();
  // Freeze timers before boot: pausing a running clock at a host wall time can
  // race behind the frame clock (Firefox), or fire recovery timers during a jump.
  // The clock belongs to the whole context, so frames already open in `page` and
  // `source` keep it running between install and pause; pause with slack ahead.
  const fixedTime = new Date('2026-01-01T00:00:00Z');
  await fresh.clock.install({ time: fixedTime });
  await fresh.clock.pauseAt(new Date(fixedTime.getTime() + 10_000));
  await fresh.goto('/');
  const frame = fresh.frameLocator('.host-window[data-window-id="main"] iframe');
  await expect(frame.locator('#editor')).toBeEnabled();
  await expect(fresh.locator('iframe.host-editor')).toHaveCount(1);
  await frame.locator('#editor').fill('Fresh initially saved');
  await fresh.clock.runFor(2000);
  await expect(frame.locator('#save-indicator')).toHaveText('Saved');
  await frame.locator('#editor').evaluate(() => {
    IDBObjectStore.prototype.put = function () { throw new DOMException('Quota exceeded', 'QuotaExceededError'); };
    IDBObjectStore.prototype.add = function () { throw new DOMException('Quota exceeded', 'QuotaExceededError'); };
  });
  await frame.locator('#editor').fill('Fresh failed save needs emergency recovery');
  await fresh.clock.runFor(2000);
  await expect.poll(() => fresh.evaluate(() => Object.entries(localStorage).some(([key, raw]) => key.startsWith('typebridge.recovery.v1.') && raw.includes('Fresh failed save needs emergency recovery')))).toBe(true);
  await fresh.getByRole('button', { name: 'Tile side by side' }).click();
  const snapshot = () => fresh.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('typebridge.recovery.v1.') || key.startsWith('typebridge.host.windows.v1'))));
  const before = await snapshot();
  expect(Object.keys(before).some(key => key.startsWith('typebridge.host.windows.v1.'))).toBe(true);
  const atReload = await page.evaluate(() => new Promise<Record<string, string>>(resolve => {
    window.addEventListener('beforeunload', () => resolve(Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('typebridge.recovery.v1.') || key.startsWith('typebridge.host.windows.v1')))), { once: true });
    (window as unknown as { releaseClear: () => void }).releaseClear();
  }));
  expect(atReload).toEqual(before);
  await expect(page.locator('iframe.host-editor')).toHaveCount(1);
  await expect(page.frameLocator('.host-window[data-window-id="main"] iframe').getByText('Storage was cleared in another tab', { exact: true })).toBeVisible();
  // The late receiver preserved both byte-for-byte before the normal replacement boot.
  expect(await fresh.evaluate(() => Object.values(localStorage).some(raw => raw.includes('Fresh failed save needs emergency recovery')))).toBe(true);
});
