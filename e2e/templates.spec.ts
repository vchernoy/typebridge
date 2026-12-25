import { expect, test } from '@playwright/test';
import { documentAction } from './settings-helpers';
import { readStoredDocs } from './storage-helpers';

// Documents → From template or example… (#390, #568): starters and examples become normal new documents.
test('a template becomes a new Markdown document; the current one is kept', async ({ page }) => {
  await page.goto('/editor.html');
  const editor = page.locator('#editor');
  await expect(editor).toBeEnabled();
  await editor.fill('My existing note');
  await expect.poll(async () => (await readStoredDocs(page)).length).toBe(1);
  await documentAction(page, '#new-from-template');
  const dialog = page.getByRole('dialog', { name: 'New from template or example' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('list', { name: 'Templates to fill in' }).getByRole('button')).toHaveCount(3);
  await expect(dialog.getByRole('list', { name: 'Examples: create your own copy' }).getByRole('button')).toHaveCount(4);
  await expect(page.locator('#template-price-quote')).toBeFocused();
  await page.locator('#template-price-quote').click();
  await expect(dialog).toHaveCount(0);
  await expect(editor).toHaveValue(/^# Price quote\n/);
  await expect(page.locator('#draft-title')).toHaveValue('Price quote');
  await expect.poll(async () => (await readStoredDocs(page, true)).length).toBe(2);
  const docs = await readStoredDocs(page, true);
  expect(docs.find(row => row.title === 'Price quote')).toMatchObject({ format: 'markdown' });
  expect(docs.find(row => row.text === 'My existing note')).toBeDefined();
  // It renders as a working form.
  await page.locator('#document-view-preview').click();
  await expect(page.locator('#rendered-document').getByRole('spinbutton', { name: 'Quantity' })).toHaveValue('3');
  await page.locator('#rendered-document').getByRole('spinbutton', { name: 'Quantity' }).fill('5');
  await expect(page.locator('#rendered-document')).toContainText('194.40');
});

test('an example opens as an own copy, with its text ready to change', async ({ page }) => {
  await page.goto('/editor.html');
  const editor = page.locator('#editor');
  await expect(editor).toBeEnabled();
  // This window shows a Markdown document in Preview; the copy still opens for editing.
  await documentAction(page, '#new-from-template');
  await page.locator('#template-lesson').click();
  await expect(page.locator('#draft-title')).toHaveValue('Lesson with a formula');
  await page.locator('#document-view-preview').click();
  await expect(page.locator('#rendered-document')).toContainText('The area of a circle');
  await expect(editor).toBeHidden();

  await documentAction(page, '#new-from-template');
  await page.getByRole('dialog', { name: 'New from template or example' }).getByRole('button', { name: /^Trip budget/ }).click();
  await expect(page.locator('#draft-title')).toHaveValue('Trip budget');
  await expect(page.locator('#document-view-edit')).toHaveAttribute('aria-pressed', 'true');
  await expect(editor).toBeVisible();
  await expect(editor).toHaveJSProperty('readOnly', false);
  await expect(editor).toHaveValue(/^# Trip budget\n/);
  await expect(page.locator('#status')).toHaveText(/New document “Trip budget”/);
  await expect.poll(async () => (await readStoredDocs(page, true)).find(row => row.title === 'Trip budget')?.format).toBe('markdown');

  // Change a formula right away; Preview uses it.
  await editor.fill((await editor.inputValue()).replace('travelCost = travelers * travel', 'travelCost = 2 * travelers * travel'));
  await expect.poll(async () => (await readStoredDocs(page, true)).find(row => row.title === 'Trip budget')?.text).toContain('2 * travelers * travel');
  await page.locator('#document-view-preview').click();
  await expect(page.locator('#rendered-document output[data-active-value="total"]')).toHaveText('400.00');

  // A second copy starts from the original text, and the first keeps its change.
  await documentAction(page, '#new-from-template');
  await page.locator('#template-trip-budget').click();
  await expect(editor).toHaveValue(/travelCost = travelers \* travel\n/);
  await expect.poll(async () => (await readStoredDocs(page, true)).filter(row => row.title === 'Trip budget').length).toBe(2);
});

test.describe('without the offline cache', () => {
  // Requests answered by the service worker would not reach the route below.
  test.use({ serviceWorkers: 'block' });

  test('the status says that an example is loading (#597)', async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(/example-texts/, async route => { await held; await route.continue(); });
    await page.goto('/editor.html');
    await expect(page.locator('#editor')).toBeEnabled();
    await documentAction(page, '#new-from-template');
    await page.locator('#template-quick-quiz').click();
    await expect(page.locator('#status')).toHaveText(/Loading “Quick quiz”/);
    release();
    await expect(page.locator('#status')).toHaveText(/New document “Quick quiz”/);
    await expect(page.locator('#draft-title')).toHaveValue('Quick quiz');
  });

  test('example texts load only when chosen; a failed load says so and creates nothing', async ({ page }) => {
    let requests = 0;
    await page.route(/example-texts/, route => { requests += 1; return route.abort(); });
    await page.goto('/editor.html');
    await expect(page.locator('#editor')).toBeEnabled();
    await page.locator('#editor').fill('Only note');
    await expect.poll(async () => (await readStoredDocs(page)).length).toBe(1);
    await documentAction(page, '#new-from-template');
    await expect(page.locator('#template-quick-quiz')).toBeVisible();
    expect(requests).toBe(0);
    await page.locator('#template-quick-quiz').click();
    await expect(page.locator('#status')).toHaveText(/Could not load “Quick quiz”/);
    expect(requests).toBeGreaterThan(0);
    await expect(page.locator('#editor')).toHaveValue('Only note');
    expect(await readStoredDocs(page)).toHaveLength(1);
  });
});

test('the chooser fits a phone and scrolls to its last choice', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await documentAction(page, '#new-from-template');
  const dialog = page.getByRole('dialog', { name: 'New from template or example' });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  const box = (await dialog.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(568);
  await page.locator('#template-cancel').scrollIntoViewIfNeeded();
  await expect(page.locator('#template-cancel')).toBeInViewport();
});

test('Cancel or Escape closes the chooser without creating a document', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill('Only note');
  await expect.poll(async () => (await readStoredDocs(page)).length).toBe(1);
  for (const close of ['cancel', 'escape'] as const) {
    await documentAction(page, '#new-from-template');
    const dialog = page.getByRole('dialog', { name: 'New from template or example' });
    await expect(dialog).toBeVisible();
    if (close === 'cancel') await page.locator('#template-cancel').click();
    else await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('#doc-menu-open')).toBeFocused();
  }
  expect(await readStoredDocs(page)).toHaveLength(1);
  await expect(page.locator('#editor')).toHaveValue('Only note');
});

test('Escape closes the chooser without touching Find or Focus mode behind it (#398 review)', async ({ page }) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill('Background note');
  await expect.poll(async () => (await readStoredDocs(page)).length).toBe(1);
  const dialog = page.getByRole('dialog', { name: 'New from template or example' });
  // Find is open behind the chooser.
  await page.locator('#find-open').click();
  await expect(page.locator('#find-bar')).toBeVisible();
  await documentAction(page, '#new-from-template');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#find-bar')).toBeVisible();
  // Focus mode is on behind the chooser.
  await page.locator('#find-text').press('Escape');
  await expect(page.locator('#find-bar')).toBeHidden();
  await page.locator('#focus-mode').click();
  await expect(page.locator('body')).toHaveClass(/focus-mode/);
  await documentAction(page, '#new-from-template');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('body')).toHaveClass(/focus-mode/);
  expect(await readStoredDocs(page)).toHaveLength(1);
});
