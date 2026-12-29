import { DATABASE_VERSION } from '../src/editor/indexeddb';
import { answerNextConfirmation, currentDocumentId } from './settings-helpers';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { documentAction, openSettings, selectDocument, setAutosave, setPrivateSession } from './settings-helpers';
import { PRIVATE_SWITCH_SAVE_FAILED } from '../src/editor/privacy';
import { readStoredDocs, writeForeignRevision } from './storage-helpers';

// Status-line races from #52. Timers are controlled with Playwright's clock and
// saves are observed in IndexedDB, so no test depends on sleeps or retries.
function storedTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open('typebridge');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const all = db.transaction('documents').objectStore('documents').getAll();
      all.onsuccess = () => { db.close(); resolve(all.result.map((draft: { text: string }) => draft.text)); };
      all.onerror = () => { db.close(); reject(all.error); };
    };
  }));
}
const status = (page: Page) => page.locator('#status-line');
const prefWarning = (page: Page) => page.locator('#preference-warning');
const AUTOSAVE_PREF_FAILED = 'Could not save the private session setting; it may reset on reload.';
const SAVE_FAILED = 'Save failed — your text is unsaved. Copy or export it, then retry by editing.';
const SAVE_FAILED_NO_STORAGE = 'Save failed — browser storage is unavailable. Copy or export your text before closing.';
const STORAGE_UNAVAILABLE = 'Storage unavailable. Copy or export unsaved text before closing.';
const AUTOSAVE_OFF = 'Autosave off — text and title are not saved and will be lost on reload';
const RETRYING = 'Saving again… The last save failed; your text stays unsaved until a save succeeds.';
// Copy may be refused by the headless clipboard; either message must keep the warning.
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
async function expectActionsKeep(page: Page, warning: string): Promise<void> {
  const tail = '\\. ' + escape(warning) + '$';
  await page.locator('#copy').click();
  await expect(status(page)).toHaveText(new RegExp('^(Copied|Copy unavailable\\. Text selected; use your device’s copy command)' + tail));
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText(new RegExp('^Text exported' + tail));
  await page.locator('#editor').evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(0, 0));
  await page.getByRole('button', { name: 'To Latin' }).click();
  await expect(status(page)).toHaveText(new RegExp('^Select text to convert' + tail));
}
// The draft list is re-rendered only after a save has updated the status line,
// so waiting for it orders a negative status assertion after the save.
async function watchDraftListRenders(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { draftListRenders: number };
    w.draftListRenders = 0;
    new MutationObserver(() => { w.draftListRenders++; })
      // A keyed refresh can update row contents without replacing the option itself.
      .observe(document.querySelector('#drafts')!, { childList: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { draftListRenders: number }).draftListRenders);
}
function breakSaves(page: Page): Promise<void> {
  return page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    (window as unknown as { restorePut: () => void }).restorePut = () => { IDBObjectStore.prototype.put = put; };
    IDBObjectStore.prototype.put = function () { throw new DOMException('Quota exceeded', 'QuotaExceededError'); };
  });
}
const restoreSaves = (page: Page) => page.evaluate(() => (window as unknown as { restorePut: () => void }).restorePut());

/** A paused Playwright clock does not settle native IndexedDB quota recovery. */
async function watchExhaustedQuotaRecoveries(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { exhaustedQuotaRecoveries: number };
    w.exhaustedQuotaRecoveries = 0;
    const getAllKeys = IDBObjectStore.prototype.getAllKeys;
    IDBObjectStore.prototype.getAllKeys = function (...args) {
      const request = getAllKeys.apply(this, args);
      if (this.name === 'versions' && args[1] === 2) {
        const tx = this.transaction, complete = tx.oncomplete;
        tx.oncomplete = event => {
          complete?.call(tx, event);
          // freeOldestVersion cannot retry the write when fewer than two versions remain.
          if (request.result.length < 2) w.exhaustedQuotaRecoveries++;
        };
      }
      return request;
    };
  });
  return () => page.evaluate(() => (window as unknown as { exhaustedQuotaRecoveries: number }).exhaustedQuotaRecoveries);
}

test('a background autosave does not replace newer conversion guidance', async ({ page }) => {
  // install() alone lets fake time flow; pause it so only runFor() fires timers.
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/editor.html');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const field = page.getByRole('textbox', { name: 'Your text' });
  await expect(field).toBeEnabled();
  await field.fill('zhuk');
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('zhuk');
  await field.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(0, 4));
  await field.press('Control+Shift+L');
  await expect(field).toHaveValue('жук');
  await expect(status(page)).toHaveText('Saving…');
  // The conversion's autosave is still pending when the guidance appears.
  await field.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(0, 0));
  await page.getByRole('button', { name: 'To Latin' }).click();
  await expect(status(page)).toHaveText('Select text to convert');
  const renders = await watchDraftListRenders(page);
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('жук');
  await expect.poll(renders).toBeGreaterThan(0);
  await expect(status(page)).toHaveText('Select text to convert');
  // The next edit returns the line to save progress.
  await field.press('End');
  await field.pressSequentially('i');
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText('Saved locally');
});

test('a failed save stays visible after later action feedback until a save succeeds', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/editor.html');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await field.fill('Сохранено');
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText('Saved locally');
  await breakSaves(page);
  await field.press('End');
  await field.pressSequentially(' несохранено');
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText(SAVE_FAILED);
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. ' + SAVE_FAILED);
  await field.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(0, 0));
  await page.getByRole('button', { name: 'To Latin' }).click();
  await expect(status(page)).toHaveText('Select text to convert. ' + SAVE_FAILED);
  await restoreSaves(page);
  await field.press('End');
  await field.pressSequentially('!');
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('Сохранено несохранено!');
  await expect(status(page)).toHaveText('Saved locally');
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported');
});

test('save progress messages are replaced when the save they announce succeeds', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Сохранено');
  await expect(status(page)).toHaveText('Saved locally');
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
  await field.press('End');
  await field.pressSequentially(' правка');
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
  await setAutosave(page, true);
  await expect.poll(() => storedTexts(page)).toContain('Сохранено правка');
  await expect(status(page)).toHaveText('Saved locally');
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  await setAutosave(page, true);
  await expect(page.locator('#autosave')).toBeEnabled();
  await expect(status(page)).toHaveText('Autosave on');
});

test('recovered text reports a completed save', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', 'yes');
    sessionStorage.setItem('typebridge.pendingDraft.v1', JSON.stringify({
      id: 'pending-status', title: 'Черновик', text: 'Восстановленный текст', updatedAt: 1, revision: 0,
    }));
  });
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toHaveValue('Восстановленный текст');
  await expect.poll(() => storedTexts(page)).toContain('Восстановленный текст');
  await expect(status(page)).toHaveText('Saved locally');
});

test('discarding text after a failed save stops reporting unsaved text', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Сохранено');
  await expect(status(page)).toHaveText('Saved locally');
  await breakSaves(page);
  await field.press('End');
  await field.pressSequentially(' несохранено');
  await expect(status(page)).toContainText('Save failed');
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  const confirmation1 = answerNextConfirmation(page, true);
  await documentAction(page, '#new-draft');
  await confirmation1;
  await expect(field).toHaveValue('');
  // A new document is not private; Autosave is already on without a toggle announce.
  await expect(page.locator('#autosave')).toBeChecked();
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported');
});

test('a save that resolves an earlier failure reports success without a new edit', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Первый');
  await expect(status(page)).toHaveText('Saved locally');
  await breakSaves(page);
  await field.press('End');
  await field.pressSequentially(' два');
  await expect(status(page)).toContainText('Save failed');
  // Switching drafts saves the failed text first.
  await restoreSaves(page);
  await documentAction(page, '#new-draft');
  await expect(field).toHaveValue('');
  await expect.poll(() => storedTexts(page)).toContain('Первый два');
  await expect(status(page)).toHaveText('Saved locally');
});

test('a background save on hiding the page clears an earlier failure', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Первый');
  await expect(status(page)).toHaveText('Saved locally');
  await breakSaves(page);
  await field.press('End');
  await field.pressSequentially(' два');
  await expect(status(page)).toContainText('Save failed');
  await documentAction(page, '#export-txt');
  await expect(status(page)).toContainText('Text exported');
  await restoreSaves(page);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => storedTexts(page)).toContain('Первый два');
  await expect(status(page)).toHaveText('Saved locally');
});

test('action feedback during a successful retry does not leave a stale failure', async ({ page }) => {
  // install() alone lets fake time flow; pause it so only runFor() fires timers.
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/editor.html');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await field.fill('Первый');
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('Первый');
  await breakSaves(page);
  await field.press('End');
  await field.pressSequentially('2');
  await page.clock.runFor(400);
  await expect(status(page)).toContainText('Save failed');
  await restoreSaves(page);
  await field.pressSequentially('3');
  await expect(status(page)).toHaveText(RETRYING);
  await documentAction(page, '#export-txt');
  await expect(status(page)).toContainText('Text exported');
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('Первый23');
  await expect(status(page)).toHaveText('Saved locally');
});

test('a failed reload backup gives way to the save that follows it', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Первый');
  await expect(status(page)).toHaveText('Saved locally');
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (key === 'typebridge.pendingDraft.v1') throw new DOMException('Quota exceeded', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await field.press('End');
  await field.pressSequentially(' два');
  // Unload starts: the backup fails, then the flush in the same handler saves the text.
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect.poll(() => storedTexts(page)).toContain('Первый два');
  await expect(status(page)).toHaveText('Saved locally');
});

test('a failed private-session preference write stays visible when toggling (#257)', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Первый');
  await expect(status(page)).toHaveText('Saved locally');
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (key === 'typebridge.autosave.v1') throw new DOMException('Blocked', 'SecurityError');
      return setItem.call(this, key, value);
    };
  });
  await openSettings(page);
  // Write fails and the control reverts; use click (not check) so Playwright does not require a lasting checked state.
  await page.locator('#private-session').click();
  await expect(prefWarning(page)).toHaveText(AUTOSAVE_PREF_FAILED);
  await expect(page.locator('#private-session')).not.toBeChecked();
  await page.locator('#settings-close').click();
  // Per-document private still works without touching the preference key.
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
  await expect(prefWarning(page)).toHaveText(AUTOSAVE_PREF_FAILED);
  await setAutosave(page, true);
  await expect(status(page)).toHaveText('Autosave on');
  await expect(prefWarning(page)).toHaveText(AUTOSAVE_PREF_FAILED);
});

test('with autosave off after a failure, action feedback keeps the unsaved warning without advising a retry', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Сохранено');
  await expect(status(page)).toHaveText('Saved locally');
  await breakSaves(page);
  await field.press('End');
  await field.pressSequentially(' несохранено');
  await expect(status(page)).toContainText('Save failed');
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  // Save failed and the change log could not cover the pre-private edit (#257).
  await expect(status(page)).toContainText(PRIVATE_SWITCH_SAVE_FAILED.replace(/\.$/, ''));
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. ' + AUTOSAVE_OFF);
});

test('without browser storage, failures do not advise retrying by editing', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: { open: () => { throw new Error('blocked'); } } });
  });
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await expect(status(page)).toContainText('Storage unavailable');
  await field.fill('Нельзя потерять');
  await expect(status(page)).toHaveText('Save failed — browser storage is unavailable. Copy or export your text before closing.');
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. Save failed — browser storage is unavailable. Copy or export your text before closing.');
  await expect(field).toHaveValue('Нельзя потерять');
});

test('a failed delete with autosave off does not promise another save', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Сохранено');
  await expect(status(page)).toHaveText('Saved locally');
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  await field.press('End');
  await field.pressSequentially(' правка');
  await page.evaluate(() => {
    IDBObjectStore.prototype.delete = function () { throw new DOMException('Unknown', 'UnknownError'); };
  });
  const confirmation2 = answerNextConfirmation(page, true);
  await documentAction(page, '#delete-draft');
  await confirmation2;
  await expect(status(page)).toHaveText('Could not delete document — your changes are unsaved; autosave is off');
  await expect(field).toHaveValue('Сохранено правка');
});

test('without browser storage, toggling private keeps the storage warning (#257)', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: { open: () => { throw new Error('blocked'); } } });
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (key === 'typebridge.autosave.v1') throw new DOMException('Blocked', 'SecurityError');
      return setItem.call(this, key, value);
    };
  });
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await openSettings(page);
  await page.locator('#private-session').click();
  await expect(prefWarning(page)).toHaveText(AUTOSAVE_PREF_FAILED);
  await expect(page.locator('#private-session')).not.toBeChecked();
  await page.locator('#settings-close').click();
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  await expect(status(page)).toHaveText(STORAGE_UNAVAILABLE);
  await expect(prefWarning(page)).toHaveText(AUTOSAVE_PREF_FAILED);
  await field.fill('Нельзя потерять');
  await expect(status(page)).toHaveText(SAVE_FAILED_NO_STORAGE);
  await setAutosave(page, true);
  await expect(page.locator('#autosave')).toBeEnabled();
  await expect(status(page)).toContainText('browser storage is unavailable');
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  // Revision-zero private documents never persist a flag (#257 step 3); keep the actual storage risk.
  await expect(status(page)).toHaveText(SAVE_FAILED_NO_STORAGE);
  await expect(prefWarning(page)).toHaveText(AUTOSAVE_PREF_FAILED);
});

test('switching to a clean draft with a private session does not report unsaved changes (#257)', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Первый');
  await expect(status(page)).toHaveText('Saved locally');
  // Global session keeps every document private, including a new draft.
  await setPrivateSession(page, true);
  await expect(page.locator('#autosave')).toBeDisabled();
  await field.press('End');
  await field.pressSequentially(' черновик');
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
  const confirmation3 = answerNextConfirmation(page, true);
  await documentAction(page, '#new-draft');
  await confirmation3;
  await expect(field).toHaveValue('');
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
});

test('with autosave off, Copy, Export and Convert keep the unsaved-changes warning until the edit is saved', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Сохранено');
  await expect(status(page)).toHaveText('Saved locally');
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  // Clean draft: no warning yet.
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported');
  await field.press('End');
  await field.pressSequentially(' правка');
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
  await expectActionsKeep(page, AUTOSAVE_OFF);
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. ' + AUTOSAVE_OFF);
  // Saving resolves the risk.
  await setAutosave(page, true);
  await expect.poll(() => storedTexts(page)).toContain('Сохранено правка');
  await expect(status(page)).toHaveText('Saved locally');
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported');
});

test('a failed IndexedDB initialization stays visible after Copy, Export and Convert', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: { open: () => { throw new Error('blocked'); } } });
  });
  // Paused fake clock: the autosave debounce runs only when the test says so.
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/editor.html');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await expect(status(page)).toHaveText(STORAGE_UNAVAILABLE);
  await expectActionsKeep(page, STORAGE_UNAVAILABLE);
  await field.fill('Нельзя потерять');
  await expect(status(page)).toHaveText(SAVE_FAILED_NO_STORAGE);
  await page.clock.runFor(400); // The debounced save fails before the actions below.
  await expect(status(page)).toHaveText(SAVE_FAILED_NO_STORAGE);
  await expectActionsKeep(page, SAVE_FAILED_NO_STORAGE);
  // Autosave off does not hide that storage is unavailable.
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. ' + SAVE_FAILED_NO_STORAGE);
  await expect(field).toHaveValue('Нельзя потерять');
});

test('a blocked database upgrade stays visible after action feedback', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: { open: () => {
      const request: { onblocked?: () => void } = {};
      queueMicrotask(() => request.onblocked?.());
      return request;
    } } });
  });
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const blocked = 'Database upgrade blocked. Close other TypeBridge tabs, then reload.';
  await expect(status(page)).toHaveText(blocked);
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. ' + blocked);
  await page.locator('#editor').fill('Текст');
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. Changes are unsaved. ' + blocked);
});

/** Hold every open of the app's database as Firefox can during an upgrade (#441): no event at all. */
async function holdDatabaseOpens(page: Page): Promise<{ reached: () => Promise<void>; release: () => Promise<void> }> {
  await page.addInitScript(() => {
    const w = window as unknown as { heldOpens: (() => void)[]; releaseOpens: () => void };
    const realOpen = IDBFactory.prototype.open;
    let released = false;
    w.heldOpens = [];
    w.releaseOpens = () => { released = true; for (const start of w.heldOpens) start(); };
    IDBFactory.prototype.open = function (name: string, version?: number) {
      if (released || name !== 'typebridge') return realOpen.call(this, name, version);
      const request = {} as Record<string, unknown>;
      w.heldOpens.push(() => {
        const real = realOpen.call(this, name, version);
        for (const key of ['result', 'error', 'transaction'] as const) Object.defineProperty(request, key, { get: () => real[key] });
        for (const type of ['upgradeneeded', 'success', 'error', 'blocked']) {
          real.addEventListener(type, event => { (request['on' + type] as ((event: Event) => void) | undefined)?.(event); });
        }
      });
      return request as unknown as IDBOpenDBRequest;
    };
  });
  return {
    reached: () => expect.poll(() => page.evaluate(() => (window as unknown as { heldOpens: unknown[] }).heldOpens.length)).toBeGreaterThan(0),
    release: () => page.evaluate(() => { (window as unknown as { releaseOpens: () => void }).releaseOpens(); }),
  };
}

for (const comparison of [false, true]) {
  test(`storage that is slow to open says so and still opens (${comparison ? 'comparison window' : 'editor'})`, async ({ page }) => {
    const opens = await holdDatabaseOpens(page);
    await page.clock.install();
    await page.goto(comparison ? `/editor.html?mode=view&doc=${crypto.randomUUID()}` : '/editor.html');
    await opens.reached();
    await page.clock.runFor(5000);
    await expect(status(page)).toHaveText('Storage is taking long to open. If this stays, close other TypeBridge tabs.');
    await expect(page.locator('#editor')).toBeDisabled();

    await opens.release();
    await expect(page.locator('#editor')).toBeEnabled();
    await expect(status(page)).toHaveText('');
    if (comparison) {
      await expect(page.locator('#viewer-notice')).toContainText('This saved document is no longer available');
      return;
    }
    await page.locator('#editor').fill('После ожидания');
    await page.clock.runFor(1000);
    await expect(page.locator('#save-indicator')).toHaveText('Saved');
    expect(await storedTexts(page)).toEqual(['После ожидания']);
  });
}

test('Autosave turned off while storage is slow to open is still reported once it opens (#624)', async ({ page }) => {
  const opens = await holdDatabaseOpens(page);
  await page.clock.install();
  await page.goto('/editor.html');
  await opens.reached();
  await page.locator('#autosave').uncheck();
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
  await page.clock.runFor(5000);
  await expect(status(page)).toHaveText('Storage is taking long to open. If this stays, close other TypeBridge tabs.');

  await opens.release();
  await expect(page.locator('#editor')).toBeEnabled();
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
  await expect(page.locator('#autosave')).not.toBeChecked();
});

test('a database upgrade in another tab stays visible after action feedback and edits', async ({ page, context }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Сохранено');
  await expect(status(page)).toHaveText('Saved locally');
  const other = await context.newPage();
  await other.goto('/404');
  await other.evaluate(version => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('typebridge', version + 1);
    open.onsuccess = () => { open.result.close(); resolve(); };
    open.onerror = () => reject(open.error);
  }), DATABASE_VERSION);
  const upgraded = 'Storage was upgraded in another tab. Copy or export unsaved text, then reload.';
  await expect(status(page)).toHaveText(upgraded);
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. ' + upgraded);
  await field.press('End');
  await field.pressSequentially(' правка');
  await expect(status(page)).toHaveText('Changes are unsaved. ' + upgraded);
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. Changes are unsaved. ' + upgraded);
  await expect(field).toHaveValue('Сохранено правка');
});

test('recovered text with autosave off keeps the unsaved warning after actions', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', 'yes');
    localStorage.setItem('typebridge.autosave.v1', 'off');
    sessionStorage.setItem('typebridge.pendingDraft.v1', JSON.stringify({
      id: 'pending-off', title: 'Черновик', text: 'Восстановленный текст', updatedAt: 1, revision: 0,
    }));
  });
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toHaveValue('Восстановленный текст');
  await expect(status(page)).toHaveText('Recovered unsaved text; autosave is off');
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. ' + AUTOSAVE_OFF);
  // Global private session locks the per-document checkbox; turn the session off to save.
  await setPrivateSession(page, false);
  await expect.poll(() => storedTexts(page)).toContain('Восстановленный текст');
  await expect(status(page)).toHaveText('Saved locally');
});

test('toggling autosave before initialization finishes does not report unavailable storage', async ({ page }) => {
  await page.addInitScript(() => {
    // Hold initialization at its ownership lock until the test releases it.
    const request = LockManager.prototype.request;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    (window as unknown as { releaseInit: () => void }).releaseInit = release;
    LockManager.prototype.request = function (this: LockManager, ...args: unknown[]) {
      return gate.then(() => (request as (...a: unknown[]) => Promise<unknown>).apply(this, args));
    } as LockManager['request'];
  });
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeDisabled();
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
  await page.evaluate(() => (window as unknown as { releaseInit: () => void }).releaseInit());
  await expect(page.locator('#editor')).toBeEnabled();
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
});

test('a database upgrade during an in-flight save keeps the storage warning', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Сохранено');
  await expect(status(page)).toHaveText('Saved locally');
  await page.evaluate(() => {
    // Simulate another tab upgrading the database while this save's write is in flight.
    // Only the document write: change-log records (#37 R2c) use put too.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (this.name !== 'documents') return put.apply(this, args);
      IDBObjectStore.prototype.put = put;
      const db = this.transaction.db;
      const result = put.apply(this, args);
      db.onversionchange?.call(db, new IDBVersionChangeEvent('versionchange', { oldVersion: 1, newVersion: 2 }));
      return result;
    };
  });
  await field.press('End');
  await field.pressSequentially(' правка');
  const upgraded = 'Storage was upgraded in another tab. Copy or export unsaved text, then reload.';
  await expect.poll(() => storedTexts(page)).toContain('Сохранено правка');
  await expect(status(page)).toHaveText(upgraded);
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. ' + upgraded);
});

test('importing without browser storage reports the storage warning once', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: { open: () => { throw new Error('blocked'); } } });
  });
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const confirmation4 = answerNextConfirmation(page, true);
  await page.locator('#import-file').setInputFiles({ name: 'post.txt', mimeType: 'text/plain', buffer: Buffer.from('Текст') });
  await confirmation4;
  await expect(status(page)).toHaveText('Import failed: browser storage cannot be used. ' + STORAGE_UNAVAILABLE);
});

// Keystrokes 100 ms apart never let the 300 ms autosave debounce fire.
async function typeFasterThanAutosave(page: Page, text: string, expected: string): Promise<void> {
  const field = page.locator('#editor');
  for (const char of text) {
    await field.press(char === ' ' ? 'Space' : char);
    await page.clock.runFor(100);
    await expect(status(page)).toHaveText(expected);
  }
}

test('continuous typing keeps an IndexedDB initialization failure visible', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: { open: () => { throw new Error('blocked'); } } });
  });
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/editor.html');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await expect(status(page)).toHaveText(STORAGE_UNAVAILABLE);
  await field.focus();
  await page.locator('#enabled').uncheck(); // Type Latin letters as they are.
  await field.focus();
  await typeFasterThanAutosave(page, 'abc def', SAVE_FAILED_NO_STORAGE);
  // Typing stops and the debounced save runs: storage is still unavailable.
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText(SAVE_FAILED_NO_STORAGE);
  await expect(field).toHaveValue('abc def');
});

test('continuous typing keeps a failed save visible until a commit succeeds', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/editor.html');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await page.locator('#enabled').uncheck();
  await field.focus();
  const renders = await watchDraftListRenders(page);
  await field.pressSequentially('saved');
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('saved');
  // The save finishes with a draft-list refresh; wait so no save is still in flight.
  await expect.poll(renders).toBeGreaterThan(0);
  await expect(status(page)).toHaveText('Saved locally');
  await breakSaves(page);
  await field.pressSequentially(' x');
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText(SAVE_FAILED);
  // Each keystroke would reset the debounce; the failure must stay visible.
  await typeFasterThanAutosave(page, ' more', RETRYING);
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText(SAVE_FAILED);
  // Storage recovers, but no commit has happened yet: still unsaved.
  await restoreSaves(page);
  await typeFasterThanAutosave(page, ' text', RETRYING);
  await expect.poll(() => storedTexts(page)).toContain('saved');
  expect(await storedTexts(page)).not.toContain('saved x more text');
  // Only a verified commit clears it.
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('saved x more text');
  await expect(status(page)).toHaveText('Saved locally');
  await field.pressSequentially('!');
  await expect(status(page)).toHaveText('Saving…');
});

for (const failure of ['blocked IndexedDB', 'quota failure'] as const) {
  test(`a failed debounced save keeps newer action feedback with its warning (${failure})`, async ({ page }) => {
    if (failure === 'blocked IndexedDB') {
      await page.addInitScript(() => {
        Object.defineProperty(window, 'indexedDB', { value: { open: () => { throw new Error('blocked'); } } });
      });
    }
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await page.goto('/editor.html');
    await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
    const field = page.locator('#editor');
    await expect(field).toBeEnabled();
    let warning = SAVE_FAILED_NO_STORAGE;
    let quotaRecoveries: (() => Promise<number>) | undefined;
    if (failure === 'quota failure') {
      await field.fill('Сохранено');
      await page.clock.runFor(400);
      await expect(status(page)).toHaveText('Saved locally');
      await breakSaves(page);
      await field.press('End');
      await field.pressSequentially(' a');
      await page.clock.runFor(400);
      await expect(status(page)).toHaveText(SAVE_FAILED);
      warning = SAVE_FAILED;
      quotaRecoveries = await watchExhaustedQuotaRecoveries(page);
    }
    // Edit, then act before the debounced save runs and fails.
    await field.press('End');
    await field.pressSequentially(' b');
    await documentAction(page, '#export-txt');
    await expect(status(page)).toHaveText('Text exported. ' + warning);
    await page.clock.runFor(400);
    // The action already carries the old warning; its text alone cannot prove this save settled.
    if (quotaRecoveries) await expect.poll(quotaRecoveries).toBe(1);
    await expect(status(page)).toHaveText('Text exported. ' + warning);
    // The next edit still shows progress without hiding the failure.
    await field.pressSequentially('c');
    await expect(status(page)).toHaveText(failure === 'quota failure' ? RETRYING : SAVE_FAILED_NO_STORAGE);
  });
}

test('a failed delete without storage and with autosave off keeps the storage warning', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: { open: () => { throw new Error('blocked'); } } });
  });
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await setAutosave(page, false);
  await expect(page.locator('#autosave')).toBeEnabled();
  await field.fill('Нельзя потерять');
  await expect(status(page)).toHaveText(SAVE_FAILED_NO_STORAGE);
  const confirmation5 = answerNextConfirmation(page, true);
  await documentAction(page, '#delete-draft');
  await confirmation5;
  await expect(status(page)).toHaveText('Could not delete document — your text is kept. ' + SAVE_FAILED_NO_STORAGE);
  await expect(field).toHaveValue('Нельзя потерять');
});

const CONFLICT_COPY = 'Another tab changed this document. Your edits were saved as a conflict copy.';
const CONFLICT_COPY_LEFT = 'Another tab changed the document you left. Your edits were saved as a conflict copy.';
/** ui/status-line.ts CONFLICT_REANNOUNCE_DELAY_MS. */
const CONFLICT_REANNOUNCE_DELAY_MS = 100;
/** Record every text the conflict live region shows, in order. */
async function recordConflictNotice(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { conflictTexts: string[] };
    const notice = document.querySelector('#conflict-notice')!;
    w.conflictTexts = [];
    new MutationObserver(() => { w.conflictTexts.push(notice.textContent ?? ''); })
      .observe(notice, { childList: true, characterData: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { conflictTexts: string[] }).conflictTexts);
}
const UPGRADED = 'Storage was upgraded in another tab. Copy or export unsaved text, then reload.';

/**
 * Force the next save into a conflict copy by committing a newer revision the way an older
 * TypeBridge build without edit ownership would (#159 W4 keeps a second current tab read-only).
 */
async function createForeignRevision(page: Page, _context: BrowserContext, text: string): Promise<void> {
  const row = (await readStoredDocs(page)).find(draft => draft.text === text);
  expect(row).toBeDefined();
  await writeForeignRevision(page, { text: 'Версия другой вкладки' }, row!.id);
}

async function prepareConflict(page: Page, context: BrowserContext, withTargetDraft = false) {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.goto('/editor.html');
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  let targetId = '';
  if (withTargetDraft) {
    await field.fill('Целевой черновик');
    await page.clock.runFor(400);
    await expect(status(page)).toHaveText('Saved locally');
    targetId = await currentDocumentId(page);
    await documentAction(page, '#new-draft');
    await expect(field).toHaveValue('');
  }
  const renders = await watchDraftListRenders(page);
  await field.fill('Исходный');
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('Исходный');
  await expect.poll(renders).toBeGreaterThan(0);
  await expect(status(page)).toHaveText('Saved locally');
  await createForeignRevision(page, context, 'Исходный');
  return { field, renders, targetId };
}

async function captureConnectionOnNextAdd(page: Page): Promise<void> {
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
      IDBObjectStore.prototype.add = add;
      (window as unknown as { typebridgeDb: IDBDatabase }).typebridgeDb = this.transaction.db;
      return add.apply(this, args);
    };
  });
}

async function upgradeCapturedConnection(page: Page): Promise<void> {
  await page.evaluate(() => {
    const db = (window as unknown as { typebridgeDb: IDBDatabase }).typebridgeDb;
    db.onversionchange?.call(db, new IDBVersionChangeEvent('versionchange', { oldVersion: 1, newVersion: 2 }));
  });
}

test('a database upgrade while a conflict copy is written keeps the storage warning', async ({ page, context }) => {
  const { field } = await prepareConflict(page, context);
  await page.evaluate(() => {
    // Another tab upgrades the database while the conflict copy is being added.
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
      IDBObjectStore.prototype.add = add;
      const db = this.transaction.db;
      const result = add.apply(this, args);
      db.onversionchange?.call(db, new IDBVersionChangeEvent('versionchange', { oldVersion: 1, newVersion: 2 }));
      return result;
    };
  });
  await field.press('End');
  await field.pressSequentially(' — правка');
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('Исходный — правка');
  await expect(status(page)).toHaveText(CONFLICT_COPY + ' ' + UPGRADED);
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. ' + UPGRADED);
});

test('a database upgrade after a conflict copy keeps the conflict notice with the storage warning', async ({ page, context }) => {
  const { field, renders } = await prepareConflict(page, context);
  await captureConnectionOnNextAdd(page);
  await field.press('End');
  await field.pressSequentially(' — правка');
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('Исходный — правка');
  await expect.poll(renders).toBeGreaterThan(1);
  await expect(status(page)).toHaveText(CONFLICT_COPY);
  // Upgrade arrives after the conflict copy has already been announced.
  await upgradeCapturedConnection(page);
  await expect(status(page)).toHaveText(CONFLICT_COPY + ' ' + UPGRADED);
  await documentAction(page, '#export-txt');
  await expect(status(page)).toHaveText('Text exported. ' + UPGRADED);
});

for (const upgradeAfterFailure of [false, true]) {
  test(`a failed follow-up save retains conflict feedback; later upgrade=${upgradeAfterFailure}`, async ({ page, context }) => {
    const { field } = await prepareConflict(page, context);
    await page.evaluate(() => {
      const state = window as unknown as { typebridgeDb: IDBDatabase; holdConflict: boolean; conflictHeld: boolean };
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
        IDBObjectStore.prototype.add = add;
        state.typebridgeDb = this.transaction.db;
        state.holdConflict = true;
        const copyId = (args[0] as { id: string }).id;
        const result = add.apply(this, args);
        // Keep the real transaction alive until actual keyboard input has changed the buffer.
        result.addEventListener('success', () => {
          state.conflictHeld = true;
          const keepAlive = (): void => {
            if (state.holdConflict) this.get(copyId).addEventListener('success', keepAlive);
          };
          keepAlive();
        });
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...values: Parameters<IDBObjectStore['put']>) {
          if (this.name === 'documents' && (values[0] as { id: string }).id === copyId) {
            IDBObjectStore.prototype.put = put;
            throw new DOMException('Quota exceeded', 'QuotaExceededError');
          }
          return put.apply(this, values);
        };
        return result;
      };
    });
    await field.press('End');
    await field.pressSequentially(' — правка');
    await page.clock.runFor(400);
    await expect.poll(() => page.evaluate(() => (window as unknown as { conflictHeld: boolean }).conflictHeld)).toBe(true);
    await field.pressSequentially('!');
    // Let the key land before releasing the save (pressSequentially can return first).
    await expect(field).toHaveValue('Исходный — правка!');
    await page.evaluate(() => { (window as unknown as { holdConflict: boolean }).holdConflict = false; });
    await expect.poll(() => storedTexts(page)).toContain('Исходный — правка');
    await expect(field).toHaveValue('Исходный — правка!');
    await expect(status(page)).toHaveText(CONFLICT_COPY + ' ' + SAVE_FAILED);
    if (upgradeAfterFailure) {
      await upgradeCapturedConnection(page);
      await expect(status(page)).toHaveText(CONFLICT_COPY + ' Changes are unsaved. ' + UPGRADED);
      await expect(field).toHaveValue('Исходный — правка!');
    } else {
      // The injected failure is one-shot: retry succeeds but does not erase the conflict notice.
      await field.pressSequentially('?');
      await page.clock.runFor(400);
      await expect.poll(() => storedTexts(page)).toContain('Исходный — правка!?');
      await expect(status(page)).toHaveText(CONFLICT_COPY + ' Saved locally');
    }
  });
}

for (const upgradeDuringRefresh of [false, true]) {
  test(`draft-list refresh failure precedes fresh storage risk; upgrade during refresh=${upgradeDuringRefresh}`, async ({ page, context }) => {
    const { field } = await prepareConflict(page, context);
    await page.evaluate(duringRefresh => {
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
        IDBObjectStore.prototype.add = add;
        const db = this.transaction.db;
        const result = add.apply(this, args);
        (window as unknown as { typebridgeDb: IDBDatabase }).typebridgeDb = db;
        if (!duringRefresh) db.onversionchange?.call(db, new IDBVersionChangeEvent('versionchange', { oldVersion: 1, newVersion: 2 }));
        return result;
      };
      // Fail post-save rendering, including reconciled option contents rather than only the list root.
      const replaceChildren = Element.prototype.replaceChildren;
      Element.prototype.replaceChildren = function (this: Element, ...args: Parameters<Element['replaceChildren']>) {
        if (this.id === 'drafts' || this.id.startsWith('drafts-option-')) {
          Element.prototype.replaceChildren = replaceChildren;
          if (duringRefresh) {
            const db = (window as unknown as { typebridgeDb: IDBDatabase }).typebridgeDb;
            db.onversionchange?.call(db, new IDBVersionChangeEvent('versionchange', { oldVersion: 1, newVersion: 2 }));
          }
          throw new DOMException('InvalidStateError', 'InvalidStateError');
        }
        return replaceChildren.apply(this, args);
      };
    }, upgradeDuringRefresh);
    await field.press('End');
    await field.pressSequentially(' — правка');
    await page.clock.runFor(400);
    await expect.poll(() => storedTexts(page)).toContain('Исходный — правка');
    await expect(status(page)).toHaveText(CONFLICT_COPY + ' Document list could not be refreshed. ' + UPGRADED);
  });
}

for (const upgrade of [false, true]) {
  test(`opening a new draft clears conflict feedback; storage upgraded=${upgrade}`, async ({ page, context }) => {
    const { field, renders } = await prepareConflict(page, context);
    // Capture the page's live IDB connection during the conflict write.
    await captureConnectionOnNextAdd(page);
    await field.press('End');
    await field.pressSequentially(' — правка');
    await page.clock.runFor(400);
    await expect.poll(() => storedTexts(page)).toContain('Исходный — правка');
    await expect.poll(renders).toBeGreaterThan(1);
    await expect(status(page)).toHaveText(CONFLICT_COPY);
    if (upgrade) await upgradeCapturedConnection(page);
    await documentAction(page, '#new-draft');
    await expect(field).toHaveValue('');
    await expect(status(page)).toHaveText(upgrade ? UPGRADED : 'Saved locally');
    await expect.poll(() => storedTexts(page)).toContain('Исходный — правка');
  });
}

test('switch-time conflict is announced after the selected draft loads', async ({ page, context }) => {
  const { field, targetId } = await prepareConflict(page, context, true);
  await field.press('End');
  await field.pressSequentially(' — правка');
  // No debounce: selecting B must first flush stale A into a conflict copy.
  await selectDocument(page, targetId);
  await expect(field).toHaveValue('Целевой черновик');
  await expect.poll(() => storedTexts(page)).toContain('Исходный — правка');
  await expect(status(page)).toHaveText(CONFLICT_COPY_LEFT + ' Saved locally');
  // Once announced, the notice must not follow the user to another document.
  await documentAction(page, '#new-draft');
  await expect(field).toHaveValue('');
  await expect(status(page)).toHaveText('Saved locally');
});

for (const action of ['switch', 'delete'] as const) {
  test(`a committed conflict stays visible during slow ${action} ownership transfer (#97)`, async ({ page, context }) => {
    const { field, targetId } = await prepareConflict(page, context, action === 'switch');
    await page.evaluate(() => {
      (window as unknown as { __typebridgeDelayAcquireMs: number }).__typebridgeDelayAcquireMs = 1_000;
    });
    await field.press('End');
    await field.pressSequentially('!');
    if (action === 'switch') {
      await selectDocument(page, targetId);
    } else {
      const confirmation = answerNextConfirmation(page, true);
      await documentAction(page, '#delete-draft');
      await confirmation;
    }
    await expect.poll(() => storedTexts(page)).toContain('Исходный!');
    // Commit completed, but fake time holds ownership transfer and the final notice.
    await expect(page.locator('#conflict-notice')).toHaveText('');
    await expect(status(page)).toHaveText('Saved locally');
    await page.evaluate(() => {
      (window as unknown as { __typebridgeDelayAcquireMs: number }).__typebridgeDelayAcquireMs = 0;
    });
    await page.clock.runFor(1_000);
    if (action === 'switch') {
      await expect(field).toHaveValue('Целевой черновик');
      await expect(status(page)).toHaveText(CONFLICT_COPY_LEFT + ' Saved locally');
    } else {
      await expect(field).toHaveValue('Исходный!');
      await expect(status(page)).toHaveText('Could not delete original — your changes were saved as a conflict copy.');
    }
  });
}

test('a template after a conflict flush keeps the left-draft conflict notice (#398 review)', async ({ page, context }) => {
  const { field } = await prepareConflict(page, context);
  await field.press('End');
  await field.pressSequentially(' — правка');
  await documentAction(page, '#new-from-template');
  await page.locator('#template-price-quote').click();
  await expect(field).toHaveValue(/^# Price quote\n/);
  await expect.poll(() => storedTexts(page)).toContain('Исходный — правка');
  await expect(status(page)).toHaveText(CONFLICT_COPY_LEFT + ' New document “Price quote”.');
});

test('import after a conflict flush keeps the left-draft conflict notice', async ({ page, context }) => {
  const { field } = await prepareConflict(page, context);
  await field.press('End');
  await field.pressSequentially(' — правка');
  const confirmation6 = answerNextConfirmation(page, true);
  await page.locator('#import-file').setInputFiles({
    name: 'import.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Импортированный текст'),
  });
  await confirmation6;
  await expect(field).toHaveValue('Импортированный текст');
  await expect.poll(() => storedTexts(page)).toContain('Исходный — правка');
  await expect(status(page)).toHaveText(CONFLICT_COPY_LEFT + ' Imported as a new document');
});

test('turning autosave off clears an earlier conflict notice', async ({ page, context }) => {
  const { field } = await prepareConflict(page, context);
  await field.press('End');
  await field.pressSequentially(' — правка');
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText(CONFLICT_COPY);
  // Save finished; this notice must clear on toggle (Cancel keeps the draft).
  await setAutosave(page, false);
  await expect(page.locator('#conflict-notice')).toHaveText('');
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
});

test('a failed retry during a switch flush still announces the conflict', async ({ page, context }) => {
  const { field, targetId } = await prepareConflict(page, context, true);
  await page.evaluate(() => {
    const state = window as unknown as { holdConflict: boolean; conflictHeld: boolean; copyId: string };
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
      IDBObjectStore.prototype.add = add;
      state.holdConflict = true;
      state.copyId = (args[0] as { id: string }).id;
      const result = add.apply(this, args);
      result.addEventListener('success', () => {
        state.conflictHeld = true;
        const keepAlive = (): void => {
          if (state.holdConflict) this.get(state.copyId).addEventListener('success', keepAlive);
        };
        keepAlive();
      });
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...values: Parameters<IDBObjectStore['put']>) {
        if (this.name === 'documents' && (values[0] as { id: string }).id === state.copyId) {
          IDBObjectStore.prototype.put = put;
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return put.apply(this, values);
      };
      return result;
    };
  });
  await field.press('End');
  await field.pressSequentially(' — правка');
  // The menu's own close timer never fires while the clock is paused, so selectDocument closes it
  // with ▾, which takes focus. Finish that first, or the key below can go to the button (#503).
  // The switch itself stays in its flush: the conflict copy is held until the release below.
  await selectDocument(page, targetId);
  await expect.poll(() => page.evaluate(() => (window as unknown as { conflictHeld: boolean }).conflictHeld)).toBe(true);
  // Keep dirty so persist retries after the conflict commit, then fails. Wait for the key to
  // land before releasing the save: pressSequentially can return first, and then the save
  // finished clean and the switch (correctly) went ahead — the CI flake.
  await field.pressSequentially('!');
  await expect(field).toHaveValue('Исходный — правка!');
  await page.evaluate(() => { (window as unknown as { holdConflict: boolean }).holdConflict = false; });
  await expect(field).toHaveValue('Исходный — правка!');
  await expect.poll(() => storedTexts(page)).toContain('Исходный — правка');
  // Early return must still write the notice; callers ignore switchDraft's result.
  await expect(status(page)).toContainText(CONFLICT_COPY);
  await expect(status(page)).toContainText(SAVE_FAILED);
});

test('a second identical conflict copy re-announces and keeps a space before save state', async ({ page, context }) => {
  const { field } = await prepareConflict(page, context);
  await field.press('End');
  await field.pressSequentially(' — правка');
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText(CONFLICT_COPY);
  await createForeignRevision(page, context, 'Исходный — правка');
  await field.pressSequentially('!');
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('Исходный — правка!');
  // The identical notice is cleared, and stays cleared for a real later task (not a
  // microtask) so assistive tech sees the change before it is written again (#97).
  await expect(page.locator('#conflict-notice')).toHaveText('');
  await page.clock.runFor(CONFLICT_REANNOUNCE_DELAY_MS - 1);
  await expect(page.locator('#conflict-notice')).toHaveText('');
  await page.clock.runFor(1);
  await expect(page.locator('#conflict-notice')).toHaveText(CONFLICT_COPY);
  // A later non-conflict save must keep the separator after the deferred re-announce.
  await field.pressSequentially('?');
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText(CONFLICT_COPY + ' Saved locally');
});

test('a second switch-time conflict with the same wording is announced again (#97)', async ({ page, context }) => {
  const { field, targetId } = await prepareConflict(page, context, true);
  const sourceId = await currentDocumentId(page);
  await field.press('End');
  await field.pressSequentially(' — правка');
  await selectDocument(page, targetId);
  await expect(field).toHaveValue('Целевой черновик');
  await expect(page.locator('#conflict-notice')).toHaveText(CONFLICT_COPY_LEFT);
  // The second switch flushes another stale draft into a copy while the same notice shows.
  await createForeignRevision(page, context, 'Целевой черновик');
  const texts = await recordConflictNotice(page);
  await field.press('End');
  await field.pressSequentially('!');
  await selectDocument(page, sourceId);
  await expect.poll(() => storedTexts(page)).toContain('Целевой черновик!');
  await expect(page.locator('#conflict-notice')).toHaveText('');
  await page.clock.runFor(CONFLICT_REANNOUNCE_DELAY_MS);
  await expect(page.locator('#conflict-notice')).toHaveText(CONFLICT_COPY_LEFT);
  expect(await texts()).toEqual(['', CONFLICT_COPY_LEFT]);
});

test('Autosave cannot be turned off while a document switch is flushing (#97)', async ({ page, context }) => {
  const { field, targetId } = await prepareConflict(page, context, true);
  // Hold the conflict-copy write so the switch stays in its flush.
  await page.evaluate(() => {
    const state = window as unknown as { holdConflict: boolean; conflictHeld: boolean };
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
      IDBObjectStore.prototype.add = add;
      state.holdConflict = true;
      const copyId = (args[0] as { id: string }).id;
      const result = add.apply(this, args);
      result.addEventListener('success', () => {
        state.conflictHeld = true;
        const keepAlive = (): void => {
          if (state.holdConflict) this.get(copyId).addEventListener('success', keepAlive);
        };
        keepAlive();
      });
      return result;
    };
  });
  await expect(page.locator('#autosave')).toBeEnabled();
  await field.press('End');
  await field.pressSequentially(' — правка');
  const switching = selectDocument(page, targetId);
  await expect.poll(() => page.evaluate(() => (window as unknown as { conflictHeld: boolean }).conflictHeld)).toBe(true);
  // Mid-flush the conflict notice is not shown yet, so no prompt may offer to delete that copy.
  await expect(page.locator('#autosave')).toBeDisabled();
  await page.evaluate(() => { (window as unknown as { holdConflict: boolean }).holdConflict = false; });
  await switching;
  await expect(field).toHaveValue('Целевой черновик');
  await expect(page.locator('#conflict-notice')).toHaveText(CONFLICT_COPY_LEFT);
  await expect(page.locator('#autosave')).toBeEnabled();
  await expect(page.locator('#autosave')).toBeChecked();
});

test('a failed switch after a conflict flush keeps the open-failure through a later save', async ({ page, context }) => {
  const { field, targetId } = await prepareConflict(page, context, true);
  // Hold the conflict-copy transaction, delete the target, and leave dirty true so persist's
  // finally schedules another save after switchDraft's catch has set the open-failure action.
  await page.evaluate(id => {
    const state = window as unknown as { holdConflict: boolean; conflictHeld: boolean };
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
      IDBObjectStore.prototype.add = add;
      state.holdConflict = true;
      const copyId = (args[0] as { id: string }).id;
      const result = add.apply(this, args);
      this.transaction.db.transaction('documents', 'readwrite').objectStore('documents').delete(id);
      result.addEventListener('success', () => {
        state.conflictHeld = true;
        const keepAlive = (): void => {
          if (state.holdConflict) this.get(copyId).addEventListener('success', keepAlive);
        };
        keepAlive();
      });
      return result;
    };
  }, targetId);
  await field.press('End');
  await field.pressSequentially(' — правка');
  // Close the menu before typing, while the copy is still held (see the test above, #503).
  await selectDocument(page, targetId);
  await expect.poll(() => page.evaluate(() => (window as unknown as { conflictHeld: boolean }).conflictHeld)).toBe(true);
  await field.pressSequentially('!');
  // Let the key land before the save is released (see the test above).
  await expect(field).toHaveValue('Исходный — правка!');
  await page.evaluate(() => { (window as unknown as { holdConflict: boolean }).holdConflict = false; });
  await expect(field).toHaveValue('Исходный — правка!');
  await expect(status(page)).toHaveText(CONFLICT_COPY + ' Could not open document — current text was kept');
  // The post-commit timer from the flush must not wipe the action while conflict remains.
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('Исходный — правка!');
  await expect(status(page)).toHaveText(CONFLICT_COPY + ' Could not open document — current text was kept');
});

test('refresh failure clears after a later successful conflict-draft refresh', async ({ page, context }) => {
  const { field, renders } = await prepareConflict(page, context);
  await page.evaluate(() => {
    const replace = Element.prototype.replaceChildren;
    Element.prototype.replaceChildren = function (this: Element, ...args: Parameters<Element['replaceChildren']>) {
      if (this.id === 'drafts' || this.id.startsWith('drafts-option-')) {
        Element.prototype.replaceChildren = replace;
        throw new Error('Injected list refresh failure');
      }
      return replace.apply(this, args);
    };
  });
  await field.press('End');
  await field.pressSequentially(' — правка');
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText(new RegExp('document list could not be refreshed', 'i'));
  await field.pressSequentially('!');
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('Исходный — правка!');
  await expect.poll(renders).toBeGreaterThan(1);
  await expect(status(page)).toHaveText(CONFLICT_COPY + ' Saved locally');
});

test('save and retry progress after a conflict remain visible with its notice', async ({ page, context }) => {
  const { field, renders } = await prepareConflict(page, context);
  await field.press('End');
  await field.pressSequentially(' — правка');
  await page.clock.runFor(400);
  await expect.poll(renders).toBeGreaterThan(1);
  await expect(status(page)).toHaveText(CONFLICT_COPY);
  await breakSaves(page);
  await field.pressSequentially('?');
  await expect(status(page)).toHaveText(CONFLICT_COPY + ' Saving…');
  await page.clock.runFor(400);
  await expect(status(page)).toHaveText(CONFLICT_COPY + ' ' + SAVE_FAILED);
  await field.pressSequentially('!');
  await expect(status(page)).toHaveText(CONFLICT_COPY + ' ' + RETRYING);
  await restoreSaves(page);
  await page.clock.runFor(400);
  await expect.poll(() => storedTexts(page)).toContain('Исходный — правка?!');
  await expect(status(page)).toHaveText(CONFLICT_COPY + ' Saved locally');
});

test('a failed preference write stays visible after later document saves until it is saved (#57)', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await field.fill('Первый');
  await expect(status(page)).toHaveText('Saved locally');
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    (window as unknown as { unblockPrefs: () => void }).unblockPrefs = () => { Storage.prototype.setItem = setItem; };
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (key === 'typebridge.autosave.v1' || key === 'typebridge.transliteration.enabled.v1') throw new DOMException('Blocked', 'SecurityError');
      return setItem.call(this, key, value);
    };
  });
  await page.locator('#enabled').uncheck();
  await expect(prefWarning(page)).toHaveText('Could not save the transliteration setting; it may reset on reload.');
  // Global private session writes typebridge.autosave.v1; per-doc #autosave does not (#257).
  await openSettings(page);
  await page.locator('#private-session').click();
  await expect(page.locator('#private-session')).not.toBeChecked();
  await expect(prefWarning(page)).toHaveText('Could not save the transliteration and private session settings; they may reset on reload.');
  await page.locator('#settings-close').click();
  // A successful document save does not repair the preferences.
  await field.fill('Второй');
  await expect.poll(() => storedTexts(page)).toContain('Второй');
  await expect(status(page)).toHaveText('Saved locally');
  await expect(prefWarning(page)).toBeVisible();
  // Each warning clears only when its own preference is saved.
  await page.evaluate(() => (window as unknown as { unblockPrefs: () => void }).unblockPrefs());
  await page.locator('#enabled').check();
  await expect(prefWarning(page)).toHaveText(AUTOSAVE_PREF_FAILED);
  await openSettings(page);
  await page.locator('#private-session').check();
  await expect(page.locator('#private-session')).toBeChecked();
  await expect(prefWarning(page)).toBeHidden();
  await expect(status(page)).toHaveText(AUTOSAVE_OFF);
});
