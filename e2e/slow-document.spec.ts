import { expect, test } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';

// 32 KB that keep the Markdown parser busy for about a minute (ActiveMD #702).
const slow = '!['.repeat(5461) + 'x' + '](b)'.repeat(5461);
const link = async (path: string) => {
  const result = await encodeSharePayload({ title: 'Slow', text: slow, format: 'markdown', view: 'rendered', edit: true });
  if (!result.ok) throw new Error('Could not make test link');
  return `${path}#doc=${result.payload}`;
};

test('the reading page stays responsive and shows the source of a very slow document', async ({ page }) => {
  await page.goto(await link('/read.html'));
  await expect(page.locator('#read-text')).toHaveText('Rendering…');
  // Answers at once while the Worker is busy.
  expect(await page.evaluate(() => 1 + 1)).toBe(2);
  await expect(page.locator('#read-notice')).toHaveText('This document takes too long to render. Showing its text as written.', { timeout: 20_000 });
  await expect(page.locator('#read-text')).toHaveText(slow);
});

test('an embed shows the source of a very slow document', async ({ page }) => {
  await page.goto(await link('/embed.html'));
  await expect(page.locator('#embed-notice')).toHaveText('This document takes too long to render. Showing its text as written.', { timeout: 20_000 });
});

test('Preview says that a very slow document takes too long, and Edit still works', async ({ page }) => {
  await page.goto('/editor.html');
  await page.locator('#editor').fill(slow);
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('markdown');
  await page.keyboard.press('Escape');
  await page.locator('#document-view-preview').click();
  await expect(page.locator('#rendered-document')).toHaveText('This document takes too long to render. Switch to Edit to read the source.', { timeout: 20_000 });
  await page.locator('#document-view-edit').click();
  await page.locator('#editor').fill('# Quick');
  await page.locator('#document-view-preview').click();
  await expect(page.locator('#rendered-document h1')).toHaveText('Quick');
});
