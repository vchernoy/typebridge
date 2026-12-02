import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { decodeSharePayload, encodeSharePayload, sharePayloadFromHash } from '../src/editor/share-link';
import { documentAction } from './settings-helpers';

// Compact 3. share links (#421): brotli and one byte per Cyrillic letter, encoder loaded on demand.
const source = await readFile(new URL('./fixtures/compact-share.md', import.meta.url), 'utf8');
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Share link', exact: true });

async function shareRussianDocument(page: Page): Promise<string> {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await page.locator('#draft-title').fill('Сложные проценты');
  await field.evaluate((el, value) => {
    const area = el as HTMLTextAreaElement;
    area.value = value;
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }, source);
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('markdown');
  await page.locator('#doc-menu-open').click();
  await documentAction(page, '#share-link');
  await expect(dialog(page).getByRole('button', { name: 'Copy link' })).toBeEnabled();
  const field2 = dialog(page).getByRole('textbox', { name: 'Link' });
  await expect(field2).not.toHaveValue('');
  return field2.inputValue();
}

test('Share link makes a much shorter 3. link that the reading page opens', async ({ page, context }) => {
  const link = await shareRussianDocument(page);
  const payload = sharePayloadFromHash(new URL(link).hash)!;
  expect(payload.startsWith('3.')).toBe(true);
  const decoded = await decodeSharePayload(payload, { inputSnapshots: true });
  expect(decoded).toMatchObject({ ok: true, document: { title: 'Сложные проценты', text: source, format: 'markdown' } });
  // The same document as a classic deflate link, for comparison.
  const classic = await encodeSharePayload({ title: 'Сложные проценты', text: source, format: 'markdown', view: 'rendered', edit: true });
  if (!classic.ok) throw new Error('classic encoding failed');
  expect(payload.length).toBeLessThan(classic.payload.length * 0.85);

  const reader = await context.newPage();
  await reader.goto(link);
  await expect(reader.locator('#read-text')).toContainText('Сложные проценты: как растут сбережения');
  await expect(reader.locator('#read-text')).toContainText('Compound interest in English');
});

test('without the brotli encoder, Share link falls back to a 1. link', async ({ page, context }) => {
  // A browser that blocks WebAssembly cannot run the encoder. (page.route would miss requests
  // the service worker answers, so refuse WebAssembly itself.)
  await context.addInitScript(() => {
    const refuse = () => Promise.reject(new Error('WebAssembly blocked'));
    Object.assign(WebAssembly, { instantiate: refuse, instantiateStreaming: refuse, compile: refuse, compileStreaming: refuse });
  });
  const link = await shareRussianDocument(page);
  const payload = sharePayloadFromHash(new URL(link).hash)!;
  expect(payload.startsWith('1.')).toBe(true);
  expect(await decodeSharePayload(payload)).toMatchObject({ ok: true, document: { text: source } });
});

test('opening a 1. link or a plain editor never downloads the brotli code', async ({ page }) => {
  const brotli: string[] = [];
  page.on('request', request => { if (/brotli/.test(request.url())) brotli.push(request.url()); });
  const classic = await encodeSharePayload({ title: 'Plain', text: 'Just text', format: 'plain', view: 'source', edit: true });
  if (!classic.ok) throw new Error('classic encoding failed');
  await page.goto('/read.html#doc=' + classic.payload);
  await expect(page.locator('#read-text')).toContainText('Just text');
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  expect(brotli).toEqual([]);
});
