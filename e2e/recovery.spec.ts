import { answerNextConfirmation } from './settings-helpers';
import { expect, test, type Page } from '@playwright/test';
import { documentAction, selectDocument, setAutosave } from './settings-helpers';
import { readStoredDocs, writeForeignRevision } from './storage-helpers';

test('known write failure and immediate tab close leave a recoverable Unicode copy', async ({ page, context }) => {
  await page.goto('/editor.html');
  const editor = page.locator('#editor');
  await editor.fill('Начало');
  await expect(page.locator('#status')).toContainText('Saved locally');
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () { throw new DOMException('test failure', 'QuotaExceededError'); };
  });
  // Establish lost protection before the final edit: an append still queued at close
  // belongs to the explicitly accepted in-flight loss window, not emergency fallback.
  await editor.fill('Начало — проверка отказа записи');
  await expect(page.locator('#status')).toContainText('Save failed');
  await editor.fill('Начало — последняя фраза 🙂\nВторая строка');
  page.once('dialog', dialog => dialog.accept());
  await page.close({ runBeforeUnload: true });
  const next = await context.newPage();
  await next.goto('/editor.html');
  const recover = next.getByRole('button', { name: /Recover Untitled document/ });
  await expect(recover).toBeVisible();
  await recover.click();
  await expect(next.locator('#status')).toContainText('Recovered a copy');
  await selectDocument(next, { label: 'Untitled document (recovered)' });
  await expect(next.locator('#editor')).toHaveValue('Начало — последняя фраза 🙂\nВторая строка');
  await next.reload();
  await expect(next.locator('#editor')).toHaveValue('Начало — последняя фраза 🙂\nВторая строка');
});

test('an edit whose change record and save are still pending at tab close is offered for recovery (#689)', async ({ page, context }) => {
  await page.goto('/editor.html');
  const editor = page.locator('#editor');
  await editor.fill('Начало');
  await expect(page.locator('#status')).toContainText('Saved locally');
  // The tab closes before this edit's change record or the save started on leaving can land,
  // as on a slow WebKit close; the change log protects the run, so no journal was written yet.
  await page.evaluate(() => {
    const knobs = window as unknown as { __typebridgeDelayChangeAppendMs: number; __typebridgeDelayPersistMs: number };
    knobs.__typebridgeDelayChangeAppendMs = 60_000;
    knobs.__typebridgeDelayPersistMs = 60_000;
  });
  await editor.fill('Начало — последняя фраза 🙂');
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('typebridge.recovery.v1.')))).toEqual([]);
  page.once('dialog', dialog => dialog.accept());
  await page.close({ runBeforeUnload: true });
  const next = await context.newPage();
  await next.goto('/editor.html');
  await expect(next.locator('#editor')).toHaveValue('Начало');
  const recover = next.getByRole('button', { name: /Recover Untitled document/ });
  await expect(recover).toBeVisible();
  await recover.click();
  await expect(next.locator('#status')).toContainText('Recovered a copy');
  await selectDocument(next, { label: 'Untitled document (recovered)' });
  await expect(next.locator('#editor')).toHaveValue('Начало — последняя фраза 🙂');
});

test('a leave journal recovered in another tab is not recovered again from the change log (#689)', async ({ page, context }) => {
  const changeCount = (target: Page) => target.evaluate(() => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open('typebridge');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const count = db.transaction('changes').objectStore('changes').count();
      count.onsuccess = () => { db.close(); resolve(count.result); };
      count.onerror = () => { db.close(); reject(count.error); };
    };
  }));
  await page.goto('/editor.html');
  await page.locator('#draft-title').fill('Икс');
  await page.locator('#editor').fill('Документ X');
  await expect(page.locator('#status')).toContainText('Saved locally');
  const other = await context.newPage();
  await other.goto('/editor.html');
  await documentAction(other, '#new-draft');
  await other.locator('#editor').fill('Документ Y');
  await expect(other.locator('#status')).toContainText('Saved locally');
  // The change record of the last edit lands, but the save started on leaving does not.
  await page.evaluate(() => { (window as unknown as { __typebridgeDelayPersistMs: number }).__typebridgeDelayPersistMs = 60_000; });
  await page.locator('#editor').fill('Документ X — хвост');
  await expect.poll(() => changeCount(page)).toBeGreaterThan(0);
  page.once('dialog', dialog => dialog.accept());
  await page.close({ runBeforeUnload: true });

  // The other tab recovers the leave journal first.
  const recover = other.getByRole('button', { name: /Recover Икс/ });
  await expect(recover).toBeVisible();
  await recover.click();
  await expect(other.locator('#status')).toContainText('Recovered a copy');

  // Opening the document later salvages its change records; they hold the same text.
  const third = await context.newPage();
  await third.goto('/editor.html');
  await expect(third.locator('#editor')).toBeEnabled();
  await selectDocument(third, { label: 'Икс' });
  await expect(third.locator('#editor')).toHaveValue('Документ X');
  await expect.poll(() => changeCount(third)).toBe(0);
  const copies = (await readStoredDocs(third)).filter(row => row.title === 'Икс (recovered)');
  expect(copies.map(row => row.text)).toEqual(['Документ X — хвост']);
});

test('recovery keeps a newer version from another tab and does not clear a newer journal', async ({ page, context }) => {
  await page.goto('/editor.html');
  await page.locator('#editor').fill('Оригинал');
  await expect(page.locator('#status')).toContainText('Saved locally');
  // A newer revision from a build without edit ownership (#159 W4 keeps current tabs read-only).
  await writeForeignRevision(page, { text: 'Новая версия' });
  await page.evaluate(() => { IDBObjectStore.prototype.put = function () { throw new Error('interrupted'); }; IDBObjectStore.prototype.add = function () { throw new Error('interrupted'); }; });
  await page.locator('#editor').fill('Несохранённая версия');
  await expect(page.locator('#status')).toContainText('Save failed');
  await page.close();
  const third = await context.newPage(); await third.goto('/editor.html');
  await third.getByRole('button', { name: /Recover Untitled document/ }).click();
  await expect(third.locator('#status')).toContainText('Recovered a copy');
  await selectDocument(third, { label: 'Untitled document (recovered)' });
  await expect(third.locator('#editor')).toHaveValue('Несохранённая версия');
  expect((await readStoredDocs(third)).map(row => row.text).sort()).toEqual(['Новая версия', 'Несохранённая версия'].sort());
});

test('autosave off does not create an emergency journal for new edits', async ({ page }) => {
  await page.goto('/editor.html');
  await setAutosave(page, false);
  await page.locator('#editor').fill('Только в памяти');
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('typebridge.recovery.v1.')))).toEqual([]);
});

test('journal quota failures are visible while editing remains available', async ({ page }) => {
  await page.goto('/editor.html');
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('typebridge.recovery.v1.')) throw new DOMException('quota', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await page.locator('#editor').fill('Мой текст');
  await expect(page.getByRole('alert').filter({ hasText: 'Emergency backup unavailable' })).toBeVisible();
  await expect(page.locator('#editor')).toHaveValue('Мой текст');
  await expect(page.locator('#status')).toContainText('Saved locally');
});

test('retry after committed recovery with failed journal cleanup does not duplicate copies', async ({ page, context }) => {
  await page.goto('/editor.html');
  await page.evaluate(() => { IDBObjectStore.prototype.put = function () { throw new Error('interrupted'); }; IDBObjectStore.prototype.add = function () { throw new Error('interrupted'); }; });
  await page.locator('#editor').fill('Сохранить эту запись');
  await expect(page.locator('#status')).toContainText('Save failed');
  await page.close();
  const other = await context.newPage(); await other.goto('/editor.html');
  await other.evaluate(() => {
    const original = Storage.prototype.removeItem;
    (window as unknown as { restoreRemove: () => void }).restoreRemove = () => { Storage.prototype.removeItem = original; };
    Storage.prototype.removeItem = function (key) {
      if (key.startsWith('typebridge.recovery.v1.')) throw new Error('interrupted cleanup');
      return original.call(this, key);
    };
  });
  const recover = other.getByRole('button', { name: /Recover Untitled document/ });
  await recover.click();
  await expect(other.locator('#status')).toContainText('Recovery failed');
  await other.evaluate(() => (window as unknown as { restoreRemove: () => void }).restoreRemove());
  await recover.click();
  await expect(other.locator('#status')).toContainText('Recovered a copy');
  await expect(other.locator('#drafts [role="option"]')).toHaveCount(2);
});

test('immediate reload recovers text after a failed IndexedDB save', async ({ page }) => {
  await page.addInitScript(() => {
    IDBObjectStore.prototype.put = function () { throw new Error('interrupted'); };
  });
  await page.goto('/editor.html');
  const editor = page.locator('#editor');
  await editor.fill('Быстрая строка 🙂');
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(editor).toHaveValue('Быстрая строка 🙂');
  await expect(page.locator('#status')).toContainText('Save failed');
});

test('already committed emergency snapshot is removed without a duplicate', async ({ page }) => {
  await page.goto('/editor.html');
  await page.locator('#editor').fill('Сохранённая запись 🙂');
  await expect(page.locator('#status')).toContainText('Saved locally');
  await page.evaluate(() => {
    const id = sessionStorage.getItem('typebridge.activeDraft.v1')!;
    localStorage.setItem(`typebridge.recovery.v1.closed.${id}`, JSON.stringify({ token: 'saved-token', tab: 'closed', documentId: id, revision: 0, timestamp: Date.now(), title: 'Untitled document', text: 'Сохранённая запись 🙂' }));
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('typebridge.recovery.v1.closed.')).length)).toBe(0);
  await expect(page.getByRole('button', { name: /Recover Untitled document/ })).toHaveCount(0);
  await expect(page.locator('#drafts [role="option"]')).toHaveCount(1);
});

test('confirmed discard removes only the selected unsaved snapshot', async ({ page }) => {
  await page.goto('/editor.html');
  const editor = page.locator('#editor');
  await editor.fill('Текущий черновик');
  await expect(page.locator('#status')).toContainText('Saved locally');
  await page.evaluate(() => {
    for (const token of ['a', 'b']) localStorage.setItem(`typebridge.recovery.v1.closed.${token}`, JSON.stringify({ token, tab: 'closed', documentId: token, revision: 0, timestamp: Date.now(), title: token, text: 'Несохранённый текст ' + token }));
  });
  const backupText = (token: string) => page.evaluate(key => {
    const raw = localStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as { text: string }).text;
  }, `typebridge.recovery.v1.closed.${token}`);
  await page.reload();
  // The recovery panel renders asynchronously; wait for either its ownership prompt or the backups.
  const check = page.getByRole('button', { name: 'Check emergency backups' });
  const discardA = page.getByRole('button', { name: 'Discard backup for a' });
  await expect(check.or(discardA)).toBeVisible();
  if (await check.isVisible()) await check.click();
  // Discard awaits an ownership check before the confirmation, so the click can resolve before the
  // dialog opens. Wait for each dialog so a later handler never consumes an earlier one.
  const dismissed = answerNextConfirmation(page, false);
  await discardA.click();
  await dismissed;
  await expect(discardA).toBeVisible();
  expect(await backupText('a')).toBe('Несохранённый текст a');
  const accepted = answerNextConfirmation(page, true);
  await discardA.click();
  await accepted;
  await expect(discardA).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Discard backup for b' })).toBeVisible();
  expect(await backupText('a')).toBeNull();
  expect(await backupText('b')).toBe('Несохранённый текст b');
  await expect(editor).toHaveValue('Текущий черновик');
  await expect(page.locator('#drafts [role="option"]')).toHaveCount(1);
});

test('active tab snapshots are not presented as lost; closing exposes them', async ({ page, context }) => {
  await page.goto('/editor.html');
  const other = await context.newPage(); await other.goto('/editor.html');
  await expect(other.locator('#editor')).toBeEnabled();
  await other.evaluate(() => {
    const observed = document.querySelector('[aria-label="Recover unsaved documents"]')!;
    (window as unknown as { recoveryMutations: number }).recoveryMutations = 0;
    new MutationObserver(() => { (window as unknown as { recoveryMutations: number }).recoveryMutations++; }).observe(observed, { childList: true, subtree: true });
  });
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () { throw new Error('interrupted'); };
    IDBObjectStore.prototype.add = function () { throw new Error('interrupted'); };
  });
  await page.locator('#editor').fill('Важный черновик');
  await expect(page.locator('#status')).toContainText('Save failed');
  await other.waitForTimeout(1600); // Allow the coalesced journal notification to be processed.
  await expect(other.getByRole('button', { name: /Recover Untitled document/ })).toHaveCount(0);
  expect(await other.evaluate(() => (window as unknown as { recoveryMutations: number }).recoveryMutations)).toBe(0);
  await page.close();
  const check = other.getByRole('button', { name: 'Check emergency backups' });
  await expect.poll(async () => await check.isVisible() || await other.getByRole('button', { name: /Recover Untitled document/ }).isVisible(), { timeout: 10000 }).toBe(true);
  if (await check.isVisible()) await check.click();
  await expect(other.getByRole('button', { name: /Recover Untitled document/ })).toBeVisible();
});

test('an empty recovery panel takes no space and is not exposed (#118)', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const panel = page.locator('[aria-label="Recover unsaved documents"]');
  await expect(panel).toHaveCount(1);
  await expect(panel).toBeEmpty();
  await expect(panel).toBeHidden();
  await expect(page.getByRole('region', { name: 'Recover unsaved documents' })).toHaveCount(0);
});

for (const rollback of [false, true]) {
  test(`a save keeps a newer reload backup when timestamps ${rollback ? 'go backwards' : 'are equal'} (#37)`, async ({ page }) => {
    await page.goto('/editor.html');
    const editor = page.locator('#editor');
    await expect(editor).toBeEnabled();
    await editor.fill('Сохранённая основа');
    await expect(page.locator('#status')).toContainText('Saved locally');
    await page.clock.setFixedTime(new Date('2026-01-01T00:00:00Z'));
    await page.evaluate(() => {
      const win = window as unknown as { holdSave: boolean; saveHeld: boolean };
      win.holdSave = true;
      let intercepted = false;
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args: Parameters<IDBObjectStore['put']>) {
        if (this.name !== 'documents') return put.apply(this, args);
        if (intercepted) throw new DOMException('follow-up save failed', 'QuotaExceededError');
        intercepted = true;
        const request = put.apply(this, args);
        request.addEventListener('success', () => {
          win.saveHeld = true;
          const keepAlive = (): void => {
            if (win.holdSave) this.get((args[0] as { id: string }).id).addEventListener('success', keepAlive);
          };
          keepAlive();
        });
        return request;
      };
    });
    await editor.fill('Первая правка');
    await expect.poll(() => page.evaluate(() => (window as unknown as { saveHeld: boolean }).saveHeld)).toBe(true);
    if (rollback) await page.clock.setFixedTime(new Date('2025-12-31T23:59:00Z'));
    await editor.fill('Новая несохранённая правка 🙂');
    await page.evaluate(() => {
      window.dispatchEvent(new Event('pagehide')); // Creates a newer reload backup while the first transaction is held.
      (window as unknown as { holdSave: boolean }).holdSave = false;
    });
    await expect(page.locator('#status')).toContainText('Save failed');
    const backup = await page.evaluate(() => JSON.parse(sessionStorage.getItem('typebridge.pendingDraft.v1') ?? 'null'));
    expect(backup?.text).toBe('Новая несохранённая правка 🙂');
    // Reload removes the injected write failure and must reopen the latest backup, not the older commit.
    page.once('dialog', dialog => dialog.accept());
    await page.reload();
    await expect(editor).toHaveValue('Новая несохранённая правка 🙂');
  });
}
