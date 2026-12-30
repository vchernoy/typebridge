import { expect, test, type Page } from '@playwright/test';
import { currentDocumentId, fillHostEditor, setAutosave } from './settings-helpers';
import { readStoredDocs } from './storage-helpers';

// Plain text has no Preview, so a calculator there gets one offer to switch to Markdown (#764).
const calculator = '# Loan\n\n```calc\ninput rate = 5 in 1..10\ncost = rate * 100\n```\n\n:slider[Rate]{input=rate} Cost: :value[cost]\n';
const offer = (page: Page) => page.locator('#markdown-offer');
const saved = (page: Page) => expect(page.locator('#save-indicator')).toHaveText('Saved');

async function plain(page: Page, text: string): Promise<void> {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill(text);
  await saved(page);
}

test('the offer waits for a pause, keeps focus and caret, and switches without changing the text', async ({ page }) => {
  await plain(page, '');
  const editor = page.locator('#editor');
  await editor.focus();
  await page.keyboard.insertText(calculator);
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 5));
  await expect(offer(page).getByRole('status')).toHaveText('This looks like Markdown. Switch and preview?');
  await expect(editor).toBeFocused();
  expect(await editor.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([3, 5]);
  await offer(page).getByRole('button', { name: 'Switch and preview' }).click();
  await expect(offer(page)).toBeHidden();
  await expect(page.locator('#document-view-preview')).toBeFocused();
  const preview = page.locator('#rendered-document');
  await preview.getByRole('slider', { name: 'Rate' }).fill('7');
  await expect(preview.locator('output[data-active-value="cost"]')).toHaveText('700');
  await saved(page);
  expect(await readStoredDocs(page, true)).toMatchObject([{ text: calculator, format: 'markdown' }]);
  // Going back to plain text is a choice, not a reason to ask again.
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('plain');
  await page.locator('#doc-menu-open').click();
  await editor.press('End');
  await page.keyboard.insertText('!');
  await page.waitForTimeout(1500);
  await expect(offer(page)).toBeHidden();
});

test('Keep plain text works from the keyboard and is remembered for that document only', async ({ page }) => {
  await plain(page, calculator);
  const editor = page.locator('#editor');
  await expect(offer(page)).toBeVisible();
  await editor.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(0, 0); });
  // Shift+Tab leaves an unindented line backwards, to the offer just above the text.
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#markdown-offer-decline')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(offer(page)).toBeHidden();
  await expect(editor).toBeFocused();
  await saved(page);
  expect(await readStoredDocs(page, true)).toMatchObject([{ text: calculator }]);
  const id = await currentDocumentId(page);
  await page.reload();
  await expect(editor).toHaveValue(calculator);
  await page.waitForTimeout(1500);
  await expect(offer(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('typebridge.markdownOffer.v1'))).toBe(JSON.stringify([id]));
  // Another plain document is asked about, and the offer leaves with it.
  await page.locator('#doc-menu-open').click();
  await page.locator('#new-draft').click();
  await expect(editor).toHaveValue('');
  await editor.fill(calculator);
  await expect(offer(page)).toBeVisible();
  await editor.fill('Only words now');
  await expect(offer(page)).toBeHidden();
});

test('the offer does not appear during IME composition or in a read-only window', async ({ page, context }) => {
  await plain(page, '');
  const editor = page.locator('#editor');
  await editor.evaluate((el: HTMLTextAreaElement, text) => {
    el.focus();
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    el.value = text;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: '漢', isComposing: true }));
  }, calculator + '漢');
  await page.waitForTimeout(1500);
  await expect(offer(page)).toBeHidden();
  await editor.dispatchEvent('compositionend');
  await expect(offer(page)).toBeVisible();
  await expect(editor).toBeFocused();
  await saved(page);
  const other = await context.newPage();
  await other.goto('/editor.html');
  await expect(other.locator('#editor')).toHaveValue(calculator + '漢');
  await other.waitForTimeout(1500);
  await expect(offer(other)).toBeHidden();
});

test('a private document’s answer is not stored', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await setAutosave(page, false);
  await page.locator('#editor').fill(calculator);
  await page.locator('#markdown-offer-decline').click();
  await expect(offer(page)).toBeHidden();
  await page.locator('#editor').fill(calculator + 'more');
  await page.waitForTimeout(1500);
  await expect(offer(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('typebridge.markdownOffer.v1'))).toBeNull();
});

test('on a phone the line being typed stays in view when the offer takes height from the text', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto('/');
  const main = page.frameLocator('.host-window[data-window-id="main"] iframe');
  const editor = main.locator('#editor');
  await expect(editor).toBeEnabled();
  await fillHostEditor(main, 'line\n'.repeat(40) + calculator);
  await editor.press('Control+End');
  await editor.pressSequentially('End');
  const height = () => editor.evaluate((el: HTMLTextAreaElement) => el.clientHeight);
  const before = await height();
  await expect(main.locator('#markdown-offer')).toBeVisible();
  expect(await height()).toBeLessThan(before);
  expect(await editor.evaluate((el: HTMLTextAreaElement) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(30);
});

test('the offer fits a phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await plain(page, calculator);
  await expect(offer(page)).toBeVisible();
  for (const name of ['Switch and preview', 'Keep plain text']) await expect(offer(page).getByRole('button', { name })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
