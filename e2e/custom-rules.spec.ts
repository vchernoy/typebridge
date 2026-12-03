import { expect, test } from '@playwright/test';
import { openSettings } from './settings-helpers';

test('custom rules affect new typing, persist, and leave existing text intact', async ({ page }) => {
  await page.goto('/editor.html');
  const field = page.getByRole('textbox', { name: 'Your text' });
  await expect(field).toBeEnabled();
  await field.pressSequentially('w');
  await expect(field).toHaveValue('щ');
  await openSettings(page);
  const mappings = page.getByRole('textbox', { name: 'Transliteration mappings' });
  await mappings.fill((await mappings.inputValue()).replace(/^w = щ$/m, 'w = в'));
  await page.getByRole('button', { name: 'Save rules' }).click();
  await expect(page.locator('#rules-status')).toContainText('Rules saved');
  await expect(field).toHaveValue('щ');
  await field.pressSequentially(' w');
  await expect(field).toHaveValue('щ в');
  await expect(page.locator('#status')).toContainText('Saved locally');
  await page.reload();
  const restored = page.getByRole('textbox', { name: 'Your text' });
  await expect(restored).toHaveValue('щ в');
  await expect(restored).toBeEnabled();
  await restored.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange((el as HTMLTextAreaElement).value.length, (el as HTMLTextAreaElement).value.length));
  await restored.pressSequentially(' w');
  await expect(restored).toHaveValue('щ в в');
  await openSettings(page);
  await page.getByRole('button', { name: 'Reset to defaults' }).click();
  await expect(page.locator('#rules-status')).toContainText('Default rules restored');
});

test('invalid rules are rejected without affecting conversion', async ({ page }) => {
  await page.goto('/editor.html');
  await openSettings(page);
  const mappings = page.getByRole('textbox', { name: 'Transliteration mappings' });
  await mappings.fill('w = hello');
  await page.getByRole('button', { name: 'Save rules' }).click();
  await expect(page.locator('#rules-status')).toContainText('Rules must map');
  const field = page.getByRole('textbox', { name: 'Your text' });
  await expect(field).toBeEnabled();
  await field.pressSequentially('w');
  await expect(field).toHaveValue('щ');
});

test('the reference chart lists the saved rules and the preview follows unsaved edits (#8)', async ({ page }) => {
  await page.goto('/editor.html');
  await openSettings(page);
  await page.locator('#rules-chart summary').click();
  const chart = page.getByRole('table', { name: 'Saved rules: what to type and what you get' });
  await expect(chart.getByRole('row', { name: 'w щ', exact: true })).toBeVisible();
  const sample = page.getByRole('textbox', { name: 'Try the rules' });
  await sample.fill('privet, w');
  await expect(page.locator('#rules-try-result')).toHaveText('привет, щ');
  const mappings = page.getByRole('textbox', { name: 'Transliteration mappings' });
  await mappings.fill((await mappings.inputValue()).replace(/^w = щ$/m, 'w = в'));
  await expect(page.locator('#rules-try-result')).toHaveText('привет, в');
  // The chart shows saved rules only, so it changes on Save.
  await expect(chart.getByRole('row', { name: 'w щ', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save rules' }).click();
  await expect(chart.getByRole('row', { name: 'w в (custom)', exact: true })).toBeVisible();
  await mappings.fill('w = hello');
  await expect(page.locator('#rules-try-result')).toContainText('Fix the rules to see a preview: Rules must map');
  await page.getByRole('button', { name: 'Reset to defaults' }).click();
  await expect(chart.getByRole('row', { name: 'w щ', exact: true })).toBeVisible();
  await expect(page.locator('#rules-try-result')).toHaveText('привет, щ');
});
