import { expect, test, type Page } from '@playwright/test';
import { putVersions, readVersions, type VersionRow } from './storage-helpers';
import { currentDocumentId, documentAction, fillHostEditor, openDocuments, selectDocument, setAutosave, setHostAutosave, setSetting } from './settings-helpers';

// Documents → This document → History… (#37).
const DAY = 24 * 60 * 60 * 1000;
const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'History', exact: true });
const opener = (page: Page) => page.locator('#doc-menu-open');

async function ready(page: Page): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('data-role', 'editor');
  await expect(page.locator('#editor')).toBeEnabled();
}
/** The whole stored row, with its Undo history. */
async function storedRow(page: Page, id: string): Promise<Record<string, unknown>> {
  return page.evaluate(id => new Promise<Record<string, unknown>>((resolve, reject) => {
    const open = indexedDB.open('typebridge');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, get = db.transaction('documents').objectStore('documents').get(id);
      get.onsuccess = () => { db.close(); resolve(get.result as Record<string, unknown>); };
      get.onerror = () => reject(get.error);
    };
  }), id);
}
const version = (documentId: string, revision: number, text: string, patch: Partial<VersionRow> = {}): VersionRow => ({
  documentId, revision, text, title: 'Заметка', format: 'plain', size: 2 * text.length, savedAt: Date.now() - (1000 - revision) * DAY, keptAt: Date.now(), ...patch,
});
/** A saved document and two older versions of it. */
async function withHistory(page: Page, text = 'Первая строка.\nНовый текст здесь.\n'): Promise<string> {
  await page.goto('/editor.html'); await ready(page);
  await page.locator('#editor').fill(text);
  await page.locator('#draft-title').fill('Заметка');
  await expect.poll(async () => (await storedRow(page, await currentDocumentId(page)))?.title).toBe('Заметка');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  const id = await currentDocumentId(page);
  await putVersions(page, [version(id, 998, 'Первая строка.\n'), version(id, 999, 'Первая строка.\nСтарый текст здесь.\n')]);
  return id;
}

test('lists versions newest first and compares the chosen one with the current text', async ({ page }) => {
  await withHistory(page);
  await documentAction(page, '#open-history');
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  const choices = dialog.getByRole('radio');
  await expect(choices).toHaveCount(2);
  await expect(choices.first()).toBeChecked();
  await expect(choices.first()).toBeFocused();
  await expect(dialog.locator('label').first()).toContainText('35 characters, +20');
  await expect(dialog.locator('del')).toHaveText('Старый');
  await expect(dialog.locator('ins')).toHaveText('Новый');
  await expect(dialog.getByRole('status')).toContainText('5 characters added, 6 removed');
  await page.keyboard.press('ArrowDown');
  await expect(choices.nth(1)).toBeChecked();
  await expect(dialog.locator('del')).toHaveCount(0);
  await expect(dialog.locator('ins')).toHaveText('Новый текст здесь.\n', { useInnerText: false });
  // The dialog holds the keyboard: Escape closes only it, and focus goes back to Documents.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener(page)).toBeFocused();
  await expect(page.locator('#editor')).toHaveValue('Первая строка.\nНовый текст здесь.\n');
});

test('compares only the version that the arrow keys stop on', async ({ page }) => {
  const id = await withHistory(page);
  await putVersions(page, [version(id, 997, 'Совсем другое')]);
  await page.clock.install();
  await documentAction(page, '#open-history');
  const dialog = dialogOf(page), choices = dialog.getByRole('radio');
  await expect(dialog.locator('del')).toHaveText('Старый');
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.keyboard.press('ArrowDown');
  await expect(choices.nth(1)).toBeChecked();
  // A comparison started by the key would have read its version before this later read ends.
  await readVersions(page);
  await expect(dialog.locator('del')).toHaveText('Старый');
  await expect(dialog.getByRole('button', { name: 'Open as new document' })).toBeDisabled();
  await page.keyboard.press('ArrowDown');
  await expect(choices.nth(2)).toBeChecked();
  await page.clock.runFor(100);
  await expect(dialog.locator('del')).toHaveText('Совсем другое');
  await expect(dialog.getByRole('button', { name: 'Open as new document' })).toBeEnabled();
});

test('closing a host window closes its History or template dialog before asking about unsaved text', async ({ page }) => {
  await page.goto('/');
  await expect(page.frameLocator('.host-window iframe').first().locator('#editor')).toBeEnabled({ timeout: 30_000 });
  await page.getByRole('button', { name: 'New window' }).click();
  const shell = page.locator('.host-window[data-window-id="w2"]'), frame = shell.frameLocator('iframe');
  await expect(frame.locator('#editor')).toBeEnabled({ timeout: 30_000 });
  await setHostAutosave(page, false);
  await fillHostEditor(frame, 'Несохранённый текст');
  await expect(frame.locator('#save-indicator')).toHaveText('Not saved');
  for (const [action, name] of [['#open-history', 'History'], ['#new-from-template', 'New from template or example']] as const) {
    if (await frame.locator('#doc-menu').isHidden()) await frame.locator('#doc-menu-open').click();
    await frame.locator(action).click();
    const dialog = frame.getByRole('dialog', { name, exact: true });
    await expect(dialog).toBeVisible();
    await shell.locator('.host-window-close').click();
    const question = frame.getByRole('dialog', { name: 'Close without saving?' });
    await expect.poll(() => frame.locator('body').evaluate(body => body.ownerDocument.activeElement?.textContent)).toBe('Keep editing');
    await expect(dialog).toHaveCount(0);
    await question.getByRole('button', { name: 'Keep editing' }).click();
    await expect(question).toHaveCount(0);
    await expect(frame.locator('#editor')).toHaveValue('Несохранённый текст');
  }
});

test('Open as new document leaves the original, its Undo and its revision as they were', async ({ page }) => {
  const id = await withHistory(page);
  await page.locator('#editor').press('End');
  await page.locator('#editor').pressSequentially('!');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  const text = await page.locator('#editor').inputValue();
  await expect.poll(async () => (await storedRow(page, id)).text).toBe(text);
  const before = await storedRow(page, id), versions = await readVersions(page);
  await documentAction(page, '#open-history');
  await dialogOf(page).getByRole('button', { name: 'Open as new document' }).click();
  await expect(page.locator('#editor')).toHaveValue('Первая строка.\nСтарый текст здесь.\n');
  await expect(page.locator('#draft-title')).toHaveValue(/^Заметка \(.+\)$/);
  await expect(page.locator('#status-line')).toContainText('as a new document');
  expect(await currentDocumentId(page)).not.toBe(id);
  await page.locator('#editor').fill('Правка копии');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  expect(await storedRow(page, id)).toEqual(before);
  expect((await readVersions(page)).filter(row => row.documentId === id)).toEqual(versions);
  await selectDocument(page, id);
  await expect(page.locator('#editor')).toHaveValue(text);
  await page.locator('#undo').click();
  await expect(page.locator('#editor')).not.toHaveValue(text);
});

test('Delete history asks first, and deletes only this document’s versions', async ({ page }) => {
  const id = await withHistory(page);
  await putVersions(page, [version('other', 1, 'x')]);
  const before = await storedRow(page, id);
  await documentAction(page, '#open-history');
  await dialogOf(page).getByRole('button', { name: 'Delete history…' }).click();
  const question = page.getByRole('dialog', { name: 'Delete this document’s history?' });
  await question.getByRole('button', { name: 'Keep history' }).click();
  await expect(dialogOf(page).getByRole('button', { name: 'Delete history…' })).toBeFocused();
  await expect(dialogOf(page).getByRole('radio')).toHaveCount(2);
  await page.keyboard.press('Enter');
  await question.getByRole('button', { name: 'Delete history' }).click();
  await expect(page.locator('#status-line')).toContainText('Document history deleted');
  await expect(opener(page)).toBeFocused();
  expect((await readVersions(page)).map(row => row.documentId)).toEqual(['other']);
  expect(await storedRow(page, id)).toEqual(before);
  await documentAction(page, '#open-history');
  await expect(dialogOf(page)).toContainText('No older versions yet.');
  await expect(dialogOf(page).getByRole('button')).toHaveText(['Close']);
  await expect(dialogOf(page).getByRole('button', { name: 'Close' })).toBeFocused();
});

test('says why no versions are kept', async ({ page }) => {
  await page.goto('/editor.html'); await ready(page);
  await setSetting(page, '#keep-history', false);
  await documentAction(page, '#open-history');
  await expect(dialogOf(page)).toContainText('Document history is turned off in Settings → Saving.');
  await dialogOf(page).getByRole('button', { name: 'Close' }).click();
  await expect(opener(page)).toBeFocused();
  await setAutosave(page, false);
  await documentAction(page, '#open-history');
  await expect(dialogOf(page)).toContainText('Nothing new is kept while the document is private.');
});

test('a very large version is shown without highlighting and still opens whole', async ({ page }) => {
  const id = await withHistory(page);
  const text = 'Очень длинный текст. '.repeat(30_000);
  await putVersions(page, [version(id, 1000, text, { title: 'Старое имя', format: 'markdown' })]);
  await documentAction(page, '#open-history');
  const dialog = dialogOf(page);
  await expect(dialog.getByRole('status')).toContainText('too large to compare');
  await expect(dialog.getByRole('status')).toContainText('Title then: “Старое имя”. Format then: Markdown.');
  await expect(dialog.locator('del, ins')).toHaveCount(0);
  expect((await dialog.getByRole('region').textContent())!.length).toBe(100_000);
  await dialog.getByRole('button', { name: 'Open as new document' }).click();
  // The copy is saved first and then shown. WebKit takes seconds to show one line of 630,000
  // characters, so only that step may be slow: once it is shown, the stored text must be whole.
  await expect(page.locator('#status-line')).toContainText('Opened the version of', { timeout: 20_000 });
  expect(await currentDocumentId(page)).not.toBe(id);
  expect((await storedRow(page, await currentDocumentId(page))).text === text).toBe(true);
});

test('fits a phone, and long unchanged parts are folded', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const line = 'Одна довольно длинная строка документа, которая не меняется. ';
  const id = await withHistory(page, `${Array.from({ length: 40 }, (_, i) => `${line}${i}\n`).join('')}Новый конец\n`);
  await putVersions(page, [version(id, 1000, `${Array.from({ length: 40 }, (_, i) => `${line}${i}\n`).join('')}Старый конец\n`)]);
  await documentAction(page, '#open-history');
  const dialog = dialogOf(page);
  await expect(dialog.locator('.history-gap')).toHaveText('38 unchanged lines');
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  expect(box.y + box.height).toBeLessThanOrEqual(640);
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  for (const name of ['Delete history…', 'Close', 'Open as new document']) {
    const button = dialog.getByRole('button', { name });
    await button.scrollIntoViewIfNeeded();
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await dialog.getByRole('button', { name: 'Close' }).click();
  await openDocuments(page);
  await expect(page.locator('#open-history')).toBeVisible();
});
