import { expect, test } from '@playwright/test';
import { pickDocumentRow } from './settings-helpers';

/** Renaming is reachable without knowing the title is a text field. */

test('host title bar ✎ button and Documents → Rename… both start renaming', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const frame = page.frameLocator('.host-window[data-window-id="main"] iframe');
  await expect(frame.locator('#editor')).toBeEnabled({ timeout: 30_000 });
  await frame.locator('#editor').fill('текст');
  await expect(frame.locator('#save-indicator')).toHaveText('Saved');
  const title = page.locator('.host-window[data-window-id="main"] .host-window-title');
  await expect(title).toBeEditable({ timeout: 15_000 });

  await page.getByRole('button', { name: 'Rename document' }).click();
  await expect(title).toBeFocused();
  await page.keyboard.type('Pervyj');
  await page.keyboard.press('Enter');
  await expect(title).toHaveValue('Первый');
  await expect(frame.locator('#draft-title')).toHaveValue('Первый');

  await frame.getByRole('button', { name: 'Documents', exact: true }).click();
  await frame.getByRole('button', { name: 'Rename…' }).click();
  await expect(title).toBeFocused();
  await page.keyboard.type('Vtoroj');
  await page.keyboard.press('Enter');
  await expect(title).toHaveValue('Второй');
  await expect(frame.locator('#save-indicator')).toHaveText('Saved');
});

test('Documents → Rename… focuses the title on the standalone page', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.getByRole('button', { name: 'Documents', exact: true }).click();
  await page.getByRole('button', { name: 'Rename…' }).click();
  const title = page.getByRole('textbox', { name: 'Document title' });
  await expect(title).toBeFocused();
  await page.keyboard.type('Novoe');
  await expect(title).toHaveValue('Новое');
});

test('Rename in a window that is not editing selects the whole name once it can edit', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => { localStorage.setItem('typebridge.host.layoutMode.v1', 'free'); });
  await page.goto('/');
  const a = page.frameLocator('.host-window[data-window-id="main"] iframe');
  await expect(a.locator('#editor')).toBeEnabled({ timeout: 30_000 });
  await a.locator('#editor').fill('общий');
  await expect(a.locator('#save-indicator')).toHaveText('Saved');
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('button', { name: 'Tile side by side' }).click();
  const b = page.frameLocator('.host-window[data-window-id="w2"] iframe');
  await expect(b.locator('#editor')).toBeEnabled({ timeout: 30_000 });
  await b.getByRole('button', { name: 'Documents', exact: true }).click();
  const value = await b.locator('#drafts [role="option"]', { hasText: 'общий' }).getAttribute('data-value');
  await pickDocumentRow(b, value!);
  await expect(b.locator('html')).toHaveAttribute('data-role', 'reader');

  // The editing window renames without saving yet, so the takeover carries a newer title.
  const aTitle = page.locator('.host-window[data-window-id="main"] .host-window-title');
  await expect(aTitle).toBeEditable({ timeout: 15_000 });
  await aTitle.fill('Свежее');
  const bTitle = page.locator('.host-window[data-window-id="w2"] .host-window-title');
  await page.locator('.host-window[data-window-id="w2"]').getByRole('button', { name: 'Rename document' }).click();
  await expect(b.locator('html')).toHaveAttribute('data-role', 'editor', { timeout: 10_000 });
  await expect(bTitle).toBeEditable();
  await expect(bTitle).toHaveValue('Свежее');
  await expect.poll(() => bTitle.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd]))
    .toEqual([0, 'Свежее'.length]);
});

test('Rename in another window while the editing one is saving still moves editing with one click (#501)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => { localStorage.setItem('typebridge.host.layoutMode.v1', 'free'); });
  await page.goto('/');
  const a = page.frameLocator('.host-window[data-window-id="main"] iframe');
  await expect(a.locator('#editor')).toBeEnabled({ timeout: 30_000 });
  await a.locator('#editor').fill('общий');
  await expect(a.locator('#save-indicator')).toHaveText('Saved');
  await page.getByRole('button', { name: 'New window' }).click();
  await page.getByRole('button', { name: 'Tile side by side' }).click();
  const b = page.frameLocator('.host-window[data-window-id="w2"] iframe');
  await expect(b.locator('#editor')).toBeEnabled({ timeout: 30_000 });
  await b.getByRole('button', { name: 'Documents', exact: true }).click();
  const value = await b.locator('#drafts [role="option"]', { hasText: 'общий' }).getAttribute('data-value');
  await pickDocumentRow(b, value!);
  await expect(b.locator('html')).toHaveAttribute('data-role', 'reader');

  // Hold the transaction that saves the new title, so the request below arrives during that save.
  await a.locator('html').evaluate((_html, id) => {
    const state = window as unknown as { holdSave: boolean; saveHeld: boolean };
    state.holdSave = true;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      const result = put.apply(this, args);
      if (this.name !== 'documents' || (args[0] as { id: string }).id !== id) return result;
      IDBObjectStore.prototype.put = put;
      result.addEventListener('success', () => {
        state.saveHeld = true;
        const keepAlive = (): void => {
          if (state.holdSave) this.get(id).addEventListener('success', keepAlive);
        };
        keepAlive();
      });
      return result;
    };
  }, value!);
  const aTitle = page.locator('.host-window[data-window-id="main"] .host-window-title');
  await expect(aTitle).toBeEditable({ timeout: 15_000 });
  await aTitle.fill('Свежее');
  await expect.poll(() => a.locator('html').evaluate(() => (window as unknown as { saveHeld?: boolean }).saveHeld)).toBe(true);

  // One click; the save is released in the same task, after the request has reached the owner.
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('.host-window[data-window-id="w2"] button[aria-label="Rename document"]')!.click();
    const owner = document.querySelector<HTMLIFrameElement>('.host-window[data-window-id="main"] iframe')!;
    (owner.contentWindow as unknown as { holdSave: boolean }).holdSave = false;
  });
  const bTitle = page.locator('.host-window[data-window-id="w2"] .host-window-title');
  await expect(b.locator('html')).toHaveAttribute('data-role', 'editor');
  await expect(a.locator('html')).toHaveAttribute('data-role', 'reader');
  await expect(bTitle).toBeEditable();
  await expect(bTitle).toHaveValue('Свежее');
  await expect.poll(() => bTitle.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd]))
    .toEqual([0, 'Свежее'.length]);
  await expect(b.locator('#editor')).toHaveValue('общий');
});

test('Rename… in a tab that is not editing selects the newer name once it can edit', async ({ page, context }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill('тело');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  const other = await context.newPage();
  await other.goto('/editor.html');
  await expect(other.locator('html')).toHaveAttribute('data-role', 'reader');
  // The editing tab renames; the takeover brings that newer title along.
  await page.getByRole('textbox', { name: 'Document title' }).fill('Свежее');
  await other.getByRole('button', { name: 'Documents', exact: true }).click();
  await other.getByRole('button', { name: 'Rename…' }).click();
  const title = other.getByRole('textbox', { name: 'Document title' });
  await expect(other.locator('html')).toHaveAttribute('data-role', 'editor', { timeout: 10_000 });
  await expect(title).toHaveValue('Свежее');
  await expect(title).toBeFocused();
  await expect.poll(() => title.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd]))
    .toEqual([0, 'Свежее'.length]);
});

test('Rename… in a tab that is not editing still moves editing when the lock frees after the release message (#501)', async ({ page, context }) => {
  // WebKit frees a Web Lock in another process: the editing tab can announce its release before
  // the lock is actually free. Hold every lock this tab gives up a little longer to force that order.
  await page.addInitScript(() => {
    const request = LockManager.prototype.request as (this: LockManager, name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) => Promise<unknown>;
    LockManager.prototype.request = function (this: LockManager, name: string, options: LockOptions, callback: LockGrantedCallback<unknown>) {
      return request.call(this, name, options, async (lock: Lock | null) => {
        const result: unknown = await callback(lock);
        if (lock) await new Promise(resolve => setTimeout(resolve, 300));
        return result;
      });
    } as LockManager['request'];
  });
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill('тело');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  const other = await context.newPage();
  await other.goto('/editor.html');
  await expect(other.locator('html')).toHaveAttribute('data-role', 'reader');
  await page.getByRole('textbox', { name: 'Document title' }).fill('Свежее');
  await expect(other.getByRole('textbox', { name: 'Document title' })).toHaveValue('Свежее');
  await other.getByRole('button', { name: 'Documents', exact: true }).click();
  await other.getByRole('button', { name: 'Rename…' }).click();
  const title = other.getByRole('textbox', { name: 'Document title' });
  await expect(other.locator('html')).toHaveAttribute('data-role', 'editor');
  await expect(page.locator('html')).toHaveAttribute('data-role', 'reader');
  await expect(title).toBeFocused();
  await expect.poll(() => title.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd]))
    .toEqual([0, 'Свежее'.length]);
  await expect(other.locator('#editor')).toHaveValue('тело');
});
