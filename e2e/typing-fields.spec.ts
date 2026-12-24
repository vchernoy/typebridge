import { expect, test } from '@playwright/test';
import { documentAction, openDocuments, openSettings } from './settings-helpers';

/** The two searches in Documents follow the Latin / Кириллица switch like the title and Find (#632). */

const names = (page: import('@playwright/test').Page) => page.locator('#drafts [role="option"] .doc-row-title');

test('Search documents transliterates, follows the shortcut and still closes on Escape', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#draft-title').fill('Привет');
  await page.locator('#editor').fill('один');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await documentAction(page, '#new-draft');
  await expect(page.locator('#editor')).toHaveValue('');
  await page.locator('#draft-title').fill('Privet');
  await page.locator('#editor').fill('два');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');

  await openDocuments(page);
  const search = page.getByRole('searchbox', { name: 'Search documents' });
  await expect(search).toBeFocused();
  await expect(names(page)).toHaveCount(2);
  await search.pressSequentially('privet');
  await expect(search).toHaveValue('привет');
  await expect(names(page)).toHaveText(['Привет']);

  // The shortcut switches here too, and the text already typed stays.
  await search.press('Control+Shift+Space');
  await expect(page.locator('#enabled')).not.toBeChecked();
  await expect(search).toHaveValue('привет');
  await search.fill('');
  await search.pressSequentially('privet');
  await expect(search).toHaveValue('privet');
  await expect(names(page)).toHaveText(['Privet']);
  await search.press('Control+Shift+Space');
  await expect(page.locator('#enabled')).toBeChecked();

  // Escape only closes the menu; it does not switch the mode.
  await search.press('Escape');
  await expect(page.locator('#doc-menu')).toBeHidden();
  await expect(page.locator('#doc-menu-open')).toBeFocused();
  await expect(page.locator('#enabled')).toBeChecked();

  // The next opening starts empty and joins nothing to the last search ("c" + "h" is "ч").
  await openDocuments(page);
  await expect(search).toHaveValue('');
  await search.pressSequentially('c');
  await search.press('Escape');
  await openDocuments(page);
  await search.pressSequentially('h');
  await expect(search).toHaveValue('х');
  await search.press('ControlOrMeta+z');
  await expect(search).toHaveValue('');
});

test('both Documents searches use the switch and the custom rules', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await openSettings(page);
  await page.locator('#rules-text').evaluate((el: HTMLTextAreaElement) => { el.value = 'q = щ'; });
  await page.locator('#rules-save').click();
  await expect(page.locator('#rules-status')).toHaveText('Rules saved locally');
  await page.keyboard.press('Escape');
  await expect(page.locator('#settings-panel')).toBeHidden();
  await openDocuments(page);
  const search = page.locator('#doc-search');
  await search.pressSequentially('q');
  await expect(search).toHaveValue('щ');
  await page.locator('#shared-library > summary').click();
  const shared = page.locator('#shared-search');
  await shared.pressSequentially('qi');
  await expect(shared).toHaveValue('щи');
  await shared.press('Control+Shift+Space');
  await expect(page.locator('#enabled')).not.toBeChecked();
  await shared.fill('');
  await shared.pressSequentially('qi');
  await expect(shared).toHaveValue('qi');
  await shared.press('Escape');
  await expect(page.locator('#doc-menu')).toBeHidden();
});
