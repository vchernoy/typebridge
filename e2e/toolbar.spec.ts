import { answerNextConfirmation } from './settings-helpers';
import { expect, test } from '@playwright/test';

test('the toolbar holds editing actions; Focus and Settings sit in the top bar (#123)', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const toolbar = page.getByRole('toolbar', { name: 'Editing' });
  for (const name of ['Undo', 'Redo', 'To Cyrillic', 'To Latin', 'Find', 'Copy', 'Editing tools']) {
    await expect(toolbar.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Share document', exact: true })).toBeVisible();
  expect(await toolbar.getByRole('button').count()).toBe(7);
  const topbar = page.locator('header.topbar');
  await expect(topbar.getByRole('button', { name: 'Focus mode' })).toBeVisible();
  await expect(topbar.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  // Go to line and Clear sit behind the toolbar's ⋯ Editing tools menu (#459).
  await expect(page.getByRole('menuitem', { name: 'Go to line…' })).toBeHidden();
  await expect(page.getByRole('menuitem', { name: 'Clear text…' })).toBeHidden();
});

test('the ⋯ menu works with the keyboard and closes cleanly (#123)', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await field.fill('Текст');
  const more = page.getByRole('button', { name: 'Editing tools' });
  const menu = page.getByRole('menu', { name: 'Editing tools' });
  await more.click();
  await expect(menu).toBeVisible();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('menuitem', { name: 'Go to line…' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Clear text…' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Keyboard shortcuts…' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Go to line…' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await expect(page.locator('body')).not.toHaveClass(/focus-mode/);
  // Go to line… opens the go-to bar.
  await more.click();
  await page.getByRole('menuitem', { name: 'Go to line…' }).click();
  await expect(menu).toBeHidden();
  await expect(page.locator('#goto-bar')).toBeVisible();
  await expect(page.locator('#goto-line')).toBeFocused();
  // Clear text… asks first; Cancel keeps the text, OK clears it.
  const confirmation1 = answerNextConfirmation(page, false);
  await more.click();
  await page.getByRole('menuitem', { name: 'Clear text…' }).click();
  await confirmation1;
  await expect(field).toHaveValue('Текст');
  await expect(more).toBeFocused();
  const confirmation2 = answerNextConfirmation(page, true);
  await more.click();
  await page.getByRole('menuitem', { name: 'Clear text…' }).click();
  await confirmation2;
  await expect(field).toHaveValue('');
  // A click outside closes it.
  await more.click();
  await page.locator('.brand').click();
  await expect(menu).toBeHidden();
  // Opening Documents closes it too.
  await more.click();
  await page.locator('#doc-menu-open').click();
  await expect(menu).toBeHidden();
  await expect(page.locator('#doc-menu')).toBeVisible();
});
