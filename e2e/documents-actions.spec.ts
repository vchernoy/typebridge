import { expect, test, type Page } from '@playwright/test';
import { currentDocumentId, documentAction, exportAction, openDocuments } from './settings-helpers';

// Documents panel actions (#459 PR B): grouped rows, one Export… menu, the danger zone last,
// Share only in the top bar, editing tools in the toolbar and a disabled Delete… that says why.

async function ready(page: Page, text = 'Grouped actions'): Promise<void> {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill(text);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
}

const top = (page: Page, selector: string) => page.locator(selector).evaluate(element => element.getBoundingClientRect().top);

test('actions are grouped under headings with the danger zone last', async ({ page }) => {
  await ready(page);
  await openDocuments(page);
  const panel = page.getByRole('dialog', { name: 'Documents', exact: true });
  // + New is the panel's primary action, beside Search.
  const create = panel.getByRole('button', { name: 'New document', exact: true });
  await expect(create).toHaveClass(/doc-primary/);
  expect(Math.abs((await top(page, '#new-draft')) - (await top(page, '#doc-search')))).toBeLessThanOrEqual(4);
  const groups = [
    ['This document', ['#rename-draft', '#document-format', '#open-comparison', '#open-history', '#account-save']],
    ['New from…', ['#new-from-template', '#import-draft']],
    ['Account & shared', ['#account-open', '#shared-library']],
    ['Danger zone', ['#clear-document-data', '#delete-draft']],
  ] as const;
  let previous = -Infinity;
  for (const [name, members] of groups) {
    const group = panel.getByRole('group', { name, exact: true });
    await expect(group).toBeVisible();
    await expect(group.getByRole('heading', { name, exact: true })).toBeVisible();
    for (const member of members) await expect(group.locator(member)).toBeAttached();
    const groupTop = await group.evaluate(element => element.getBoundingClientRect().top);
    expect(groupTop).toBeGreaterThan(previous);
    previous = groupTop;
  }
  // One Export… row needs no heading of its own; it sits between New from… and the shared group.
  await expect(panel.getByRole('heading', { name: 'Export' })).toHaveCount(0);
  expect(await top(page, '#export-open')).toBeGreaterThan(await top(page, '#import-draft'));
  expect(await top(page, '#export-open')).toBeLessThan(await top(page, '#doc-group-shared'));
  // Shared with me sits above the danger zone, not at the very bottom.
  expect(await top(page, '#shared-library')).toBeLessThan(await top(page, '#doc-group-danger'));
  await expect(page.locator('#doc-group-danger')).toHaveClass(/doc-danger/);
  const red = await page.locator('#delete-draft').evaluate(element => getComputedStyle(element).color);
  expect(red).toBe(await page.locator('#doc-group-danger').evaluate(element => getComputedStyle(element).borderTopColor));
  await expect(panel.getByRole('button', { name: 'Clear saved data for this document…', exact: true })).toBeVisible();
  // Rows are compact, full width and left aligned.
  const row = (await page.locator('#rename-draft').boundingBox())!;
  const groupBox = (await page.locator('#doc-group-document').boundingBox())!;
  expect(row.height).toBeLessThanOrEqual(40);
  expect(row.width).toBeGreaterThanOrEqual(groupBox.width - 2);
  // No Share link duplicate, no editing tools in Documents.
  await expect(page.locator('#share-link')).toHaveCount(0);
  await expect(panel.locator('#more-open')).toHaveCount(0);
});

test('Export… opens a keyboard menu that closes alone on Escape', async ({ page }) => {
  await ready(page);
  await openDocuments(page);
  const toggle = page.getByRole('button', { name: 'Export…', exact: true });
  const menu = page.getByRole('menu', { name: 'Export', exact: true });
  await expect(toggle).toHaveAttribute('aria-haspopup', 'menu');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(menu).toBeHidden();
  await toggle.focus();
  await page.keyboard.press('ArrowDown');
  await expect(menu).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const items = ['TXT', 'Markdown', 'JSON', 'Interactive HTML', 'Copy for ActivePress'];
  await expect(menu.getByRole('menuitem')).toHaveText(items);
  await expect(menu.getByRole('menuitem', { name: 'TXT', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Markdown', exact: true })).toBeFocused();
  // Copy for ActivePress is for Markdown documents: disabled here, and skipped by the arrow keys.
  await expect(menu.getByRole('menuitem', { name: 'Copy for ActivePress', exact: true })).toBeDisabled();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitem', { name: 'Interactive HTML', exact: true })).toBeFocused();
  await expect(menu.getByRole('menuitem', { name: 'Interactive HTML', exact: true })).toHaveAccessibleDescription(/opens offline\. Nothing is uploaded/);
  // Escape closes only the Export menu; Documents stays open with focus on Export….
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#doc-menu')).toBeVisible();
  // Enter opens it too; Tab closes it and moves on.
  await page.keyboard.press('Enter');
  await expect(menu.getByRole('menuitem', { name: 'TXT', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toBeHidden();
  await expect(page.locator('#doc-menu')).toBeVisible();
  // A second Escape closes Documents and returns focus to ▾.
  await toggle.focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#doc-menu')).toBeHidden();
  await expect(page.locator('#doc-menu-open')).toBeFocused();
});

test('choosing an export format downloads it and closes Documents', async ({ page }) => {
  await ready(page, 'Exported words');
  // Pointer: the toggle keeps Documents open; the item closes it.
  await openDocuments(page);
  await page.getByRole('button', { name: 'Export…', exact: true }).click();
  await expect(page.locator('#doc-menu')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Markdown', exact: true }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.md$/);
  await expect(page.locator('#doc-menu')).toBeHidden();
  await expect(page.locator('#export-menu')).toBeHidden();
  await expect(page.locator('#doc-menu-open')).toBeFocused();
  // Keyboard, through the helper other specs use.
  const [txt] = await Promise.all([page.waitForEvent('download'), exportAction(page, '#export-txt')]);
  expect(txt.suggestedFilename()).toMatch(/\.txt$/);
  await expect(page.locator('#doc-menu')).toBeHidden();
  // Reopening Documents starts with the Export menu closed.
  await openDocuments(page);
  await expect(page.locator('#export-menu')).toBeHidden();
  await expect(page.locator('#export-open')).toHaveAttribute('aria-expanded', 'false');
});

test('the top-bar Share button is the one Share entry', async ({ page }) => {
  await ready(page);
  await openDocuments(page);
  await expect(page.getByRole('dialog', { name: 'Documents', exact: true }).getByRole('button', { name: /share/i })).toHaveCount(0);
  const share = page.getByRole('button', { name: 'Share document', exact: true });
  await share.click();
  await expect(page.locator('#doc-menu')).toBeHidden();
  const sheet = page.getByRole('dialog', { name: 'Share link', exact: true });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(share).toBeFocused();
});

test('the toolbar ⋯ Editing tools menu offers Go to line and Keyboard shortcuts', async ({ page }) => {
  await ready(page, 'one\ntwo\nthree');
  const toolbar = page.getByRole('toolbar', { name: 'Editing' });
  const tools = toolbar.getByRole('button', { name: 'Editing tools', exact: true });
  await expect(tools).toHaveAttribute('aria-haspopup', 'menu');
  await tools.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Go to line…', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#goto-bar')).toBeVisible();
  await expect(page.locator('#goto-line')).toBeFocused();
  await page.keyboard.press('Escape');
  await tools.click();
  await page.getByRole('menuitem', { name: 'Keyboard shortcuts…', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(tools).toBeFocused();
  // Escape closes the menu alone and returns focus to ⋯.
  await tools.click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#more-menu')).toBeHidden();
  await expect(tools).toBeFocused();
});

test('the toolbar and Documents fit a 390 px phone without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, 'Phone');
  const toolbar = ['#undo', '#copy', '#more-open'];
  const rows = await Promise.all(toolbar.map(id => top(page, id)));
  expect(Math.max(...rows) - Math.min(...rows)).toBeLessThanOrEqual(4);
  await openDocuments(page);
  await page.locator('#export-open').click();
  for (const id of ['#new-draft', '#doc-search', '#export-html', '#delete-draft']) {
    const box = (await page.locator(id).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  expect(await page.locator('#doc-menu').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
});

test('a disabled Delete… explains Preview and the read-only comparison window', async ({ page, context }) => {
  await ready(page, '# Heading');
  const reason = page.locator('#delete-draft-reason');
  await openDocuments(page);
  await expect(page.locator('#delete-draft')).toBeEnabled();
  await expect(reason).toBeHidden();
  await expect(page.locator('#delete-draft')).not.toHaveAttribute('title');
  await page.locator('#document-format').selectOption('markdown');
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-view-preview').click();
  await openDocuments(page);
  const remove = page.getByRole('button', { name: 'Delete…', exact: true });
  await expect(remove).toBeDisabled();
  await expect(reason).toBeVisible();
  await expect(reason).toHaveText('Switch to Edit to delete this document.');
  await expect(remove).toHaveAttribute('title', 'Switch to Edit to delete this document.');
  await expect(remove).toHaveAccessibleDescription('Switch to Edit to delete this document.');
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-view-edit').click();
  await openDocuments(page);
  await expect(remove).toBeEnabled();
  await expect(reason).toBeHidden();
  await expect(remove).not.toHaveAttribute('aria-describedby');

  const id = await currentDocumentId(page);
  const viewer = await context.newPage();
  await viewer.goto(`/editor.html?doc=${id}&mode=view`);
  await expect(viewer.locator('#editor')).toHaveValue('# Heading');
  await openDocuments(viewer);
  const viewerDelete = viewer.getByRole('button', { name: 'Delete…', exact: true });
  await expect(viewerDelete).toBeDisabled();
  await expect(viewerDelete).toHaveAccessibleDescription('Read-only view. Delete it from the window that edits it.');
  await expect(viewer.locator('#delete-draft-reason')).toBeVisible();
});

test('Delete… asks to wait while editing moves to a new document', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => { (window as Window & { __typebridgeDelayAcquireMs?: number }).__typebridgeDelayAcquireMs = 2_000; });
  await documentAction(page, '#new-draft');
  await openDocuments(page);
  const remove = page.getByRole('button', { name: 'Delete…', exact: true });
  await expect(remove).toBeDisabled();
  await expect(remove).toHaveAccessibleDescription('Wait a moment: this window is getting ready to edit.');
  await expect(page.locator('#delete-draft-reason')).toBeVisible();
  await expect(remove).toBeEnabled();
  await expect(page.locator('#delete-draft-reason')).toBeHidden();
  await expect(remove).not.toHaveAttribute('aria-describedby');
});

test('a browser without Web Locks says why Delete… is disabled', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { get: () => undefined }));
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeVisible();
  await openDocuments(page);
  await expect(page.locator('#delete-draft')).toBeDisabled();
  await expect(page.locator('#delete-draft')).toHaveAccessibleDescription(/^Read-only: this browser cannot lock/);
});

test('Focus mode keeps Editing tools in its title bar; keyboard use returns focus to ⋯', async ({ page }) => {
  await page.goto('/editor.html');
  const editor = page.locator('#editor');
  await expect(editor).toBeEnabled();
  await editor.fill('Focus text');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await page.locator('#focus-mode').click();
  await expect(page.locator('body')).toHaveClass(/focus-mode/);
  const tools = page.getByRole('button', { name: 'Editing tools' });
  await expect(page.locator('.toolbar')).toBeHidden();
  // ⋯ sits in the Focus title bar, just before Exit.
  await expect(page.locator('.top-actions #more-open')).toBeVisible();
  expect(await page.locator('#more-open').evaluate(el => el.closest('.more-wrap')!.nextElementSibling?.id)).toBe('exit-focus');

  // Keyboard: open, move to Clear text…, keep editing; focus returns to ⋯.
  await tools.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Go to line…' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Clear text…' })).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Clear text?', exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(tools).toBeFocused();
  await expect(editor).toHaveValue('Focus text');
  await expect(page.locator('body')).toHaveClass(/focus-mode/);

  // Clear text… then confirm clears the text and stays in Focus mode.
  await tools.click();
  await page.getByRole('menuitem', { name: 'Clear text…' }).click();
  await page.getByRole('dialog', { name: 'Clear text?', exact: true }).getByRole('button', { name: 'Clear text', exact: true }).click();
  await expect(editor).toHaveValue('');
  await expect(page.locator('body')).toHaveClass(/focus-mode/);

  // Leaving Focus mode puts ⋯ back at the end of the editing toolbar.
  await page.locator('#exit-focus').click();
  await expect(page.locator('body')).not.toHaveClass(/focus-mode/);
  await expect(page.locator('.toolbar #more-open')).toBeVisible();
  await expect(page.locator('.top-actions #more-open')).toHaveCount(0);
});

test('an Editing tools action that opens nothing returns focus to ⋯', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  const tools = page.getByRole('button', { name: 'Editing tools' });
  await tools.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Clear text…' })).toBeFocused();
  // The document is empty, so Clear text… has nothing to clear and shows no dialog.
  await page.keyboard.press('Enter');
  await expect(page.locator('#more-menu')).toBeHidden();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(tools).toBeFocused();
  await expect(tools).toHaveAttribute('aria-expanded', 'false');
  // Go to line still takes focus to its own field.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.locator('#goto-line')).toBeFocused();
});
