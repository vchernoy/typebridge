import { expect, test } from '@playwright/test';
import { setSetting } from './settings-helpers';

const U = '    ';
const selection = (el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd];

test.beforeEach(async ({ page }) => {
  await page.goto('/editor.html');
  await page.locator('#enabled').uncheck();
  await expect(page.locator('#editor')).toBeEnabled();
});

test('Tab at a caret inserts one indentation unit as one undo step', async ({ page }) => {
  const editor = page.locator('#editor');
  await editor.fill('Привет');
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
  await editor.press('Tab');
  await expect(editor).toHaveValue(U + 'Привет');
  await expect(editor).toBeFocused();
  expect(await editor.evaluate(selection)).toEqual([4, 4]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor).toHaveValue('Привет');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(editor).toHaveValue(U + 'Привет');
});

test('Tab and Shift+Tab indent and outdent every selected line', async ({ page }) => {
  const editor = page.locator('#editor');
  await editor.fill('один\nдва\nтри');
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 8));
  await editor.press('Tab');
  await expect(editor).toHaveValue(U + 'один\n' + U + 'два\nтри');
  expect(await editor.evaluate(selection)).toEqual([0, 16]);
  await editor.press('Shift+Tab');
  await expect(editor).toHaveValue('один\nдва\nтри');
  expect(await editor.evaluate(selection)).toEqual([0, 8]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor).toHaveValue(U + 'один\n' + U + 'два\nтри');
});

test('keyboard users can always leave the editor', async ({ page }) => {
  const editor = page.locator('#editor');
  await editor.fill('plain line');
  // Shift+Tab with nothing to outdent moves focus backward as usual.
  await editor.press('Shift+Tab');
  await expect(editor).not.toBeFocused();
  await expect(editor).toHaveValue('plain line');
  // Turning the setting off restores normal Tab navigation, and it survives reload.
  await setSetting(page, '#tab-indent', false);
  await editor.focus();
  await editor.press('Tab');
  await expect(editor).not.toBeFocused();
  await expect(editor).toHaveValue('plain line');
  await page.reload();
  await expect(page.locator('#tab-indent')).not.toBeChecked();
});

test('Tab over blank lines keeps focus in the editor', async ({ page }) => {
  const editor = page.locator('#editor');
  await editor.fill('a\n\n\nb');
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 4));
  await editor.press('Tab');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('a\n\n\nb');
});

test('Enter keeps the indentation as one undo step; Shift+Enter does not (#639)', async ({ page }) => {
  const editor = page.locator('#editor');
  await editor.fill('  один два\nтри');
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(6, 7));
  await editor.press('Enter');
  await expect(editor).toHaveValue('  один\n  два\nтри');
  expect(await editor.evaluate(selection)).toEqual([9, 9]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor).toHaveValue('  один два\nтри');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(editor).toHaveValue('  один\n  два\nтри');
  await editor.press('Shift+Enter');
  await expect(editor).toHaveValue('  один\n  \nдва\nтри');
});

test('Enter on an indented last line keeps the caret in view (#639)', async ({ page }) => {
  const editor = page.locator('#editor');
  await editor.fill(Array.from({ length: 200 }, (_, i) => '  line ' + i).join('\n'));
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length));
  await editor.evaluate((el: HTMLTextAreaElement) => { el.scrollTop = 0; });
  await editor.press('Enter');
  expect(await editor.evaluate((el: HTMLTextAreaElement) => el.scrollTop)).toBeGreaterThan(0);
});

test('Enter on an indented line scrolls like typing, not to the middle of the view (#639)', async ({ page }) => {
  const editor = page.locator('#editor');
  await editor.fill(Array.from({ length: 300 }, (_, i) => '  line ' + i).join('\n'));
  // Caret at the end of a line in the middle of the document, at the bottom edge of the view.
  const { before, lineHeight } = await editor.evaluate((el: HTMLTextAreaElement) => {
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
    const lines = el.value.split('\n');
    const at = lines.slice(0, 151).join('\n').length;
    el.focus();
    el.setSelectionRange(at, at);
    el.scrollTop = 151 * lineHeight - el.clientHeight + parseFloat(getComputedStyle(el).paddingTop);
    return { before: el.scrollTop, lineHeight };
  });
  await editor.press('Enter');
  const after = await editor.evaluate((el: HTMLTextAreaElement) => el.scrollTop);
  expect(after - before).toBeGreaterThan(0);
  expect(after - before).toBeLessThan(lineHeight * 3);
});

test('Enter after typing is its own undo step with transliteration off (#639)', async ({ page }) => {
  const editor = page.locator('#editor');
  await editor.fill('');
  await editor.pressSequentially('  ab');
  await editor.press('Enter');
  await editor.pressSequentially('cd');
  await expect(editor).toHaveValue('  ab\n  cd');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor).toHaveValue('  ab\n  ');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor).toHaveValue('  ab');
});
