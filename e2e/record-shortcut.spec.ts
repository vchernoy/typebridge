import { expect, test } from '@playwright/test';
import { openSettings } from './settings-helpers';

/** Settings → Transliteration shortcut → Record keys… (#69, #105). */
const KEY = 'typebridge.transliteration.shortcut.v1';

test('recorded keys replace the shortcut, survive a reload and are undone by Reset', async ({ page }) => {
  await page.goto('/editor.html');
  const editor = page.locator('#editor');
  await expect(editor).toBeEnabled();
  await openSettings(page);
  const record = page.locator('#shortcut-record');
  const status = page.locator('#shortcut-status');
  const select = page.locator('#translit-shortcut');
  await record.click();
  await expect(record).toHaveText('Press the keys…');
  await expect(record).toBeFocused();
  // A key already in use is refused by name, does not act, and recording goes on.
  await page.keyboard.press('Control+f');
  await expect(status).toContainText('Ctrl+F is already Find');
  await expect(page.locator('#find-bar')).toBeHidden();
  await page.keyboard.press('j');
  await expect(status).toContainText('Add Ctrl to the key');
  await page.keyboard.press('Control+Shift+j');
  await expect(status).toHaveText('Shortcut saved: Ctrl+Shift+J');
  await expect(record).toHaveText('Record keys…');
  await expect(select.locator('option:checked')).toHaveText('Your keys (Ctrl+Shift+J)');
  await expect(page.locator('#shortcut-label')).toHaveText('(Ctrl+Shift+J)');
  expect(await page.evaluate(key => localStorage.getItem(key), KEY)).toBe('custom:Ctrl+Shift+KeyJ');

  await editor.press('Control+Shift+Space');
  await expect(page.locator('#enabled')).toBeChecked();
  await editor.press('Control+Shift+j');
  await expect(page.locator('#enabled')).not.toBeChecked();
  await page.reload();
  await expect(editor).toBeEnabled();
  await expect(page.locator('#shortcut-label')).toHaveText('(Ctrl+Shift+J)');
  await editor.press('Control+Shift+j');
  await expect(page.locator('#enabled')).toBeChecked();

  await openSettings(page);
  await page.locator('#shortcut-reset').click();
  await expect(select).toHaveValue('default');
  await editor.press('Control+Shift+j');
  await expect(page.locator('#enabled')).toBeChecked();
});

test('recording works from the keyboard alone, and Escape or leaving cancels it', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await openSettings(page);
  const record = page.locator('#shortcut-record');
  await record.focus();
  await page.keyboard.press('Enter');
  await expect(record).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(record).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#shortcut-status')).toHaveText('Recording cancelled');
  await expect(page.locator('#settings-panel')).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(record).toHaveAttribute('aria-pressed', 'false');
  await expect(record).not.toBeFocused();
  await expect(page.locator('#shortcut-status')).toContainText('Recording stopped');
  // Space as the recorded key does not press the button again when it is let go.
  await record.focus();
  await page.keyboard.press('Space');
  await expect(record).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Control+Space');
  await expect(page.locator('#shortcut-status')).toHaveText('Shortcut saved: Ctrl+Space');
  await expect(record).toHaveAttribute('aria-pressed', 'false');
  // Held keys, let go in either order, do not start recording again.
  await page.keyboard.press('Enter');
  await page.keyboard.down('Control');
  await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  await page.keyboard.up('Control');
  await page.keyboard.up('Space');
  await expect(page.locator('#shortcut-status')).toHaveText('Shortcut saved: Ctrl+Space');
  await expect(record).toHaveAttribute('aria-pressed', 'false');
  // The next Escape closes Settings as usual.
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings-panel')).toBeHidden();
});

test('keys recorded in the host Settings reach every window and its title bar', async ({ page }) => {
  await page.goto('/');
  const frame = page.frameLocator('.host-window iframe.host-editor').first();
  await expect(frame.locator('#editor')).toBeEnabled({ timeout: 30_000 });
  await openSettings(page);
  await page.locator('#shortcut-record').click();
  await page.keyboard.press('Control+Shift+j');
  await expect(page.locator('#shortcut-status')).toHaveText('Shortcut saved: Ctrl+Shift+J');
  await expect(page.locator('#host-shortcut-label')).toHaveText('(Ctrl+Shift+J)');
  await frame.locator('#editor').press('Control+Shift+j');
  await expect(page.locator('#host-enabled')).not.toBeChecked();
  await page.locator('.host-window-title').first().press('Control+Shift+j');
  await expect(page.locator('#host-enabled')).toBeChecked();
});
