import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createShareEmbed, embedCode } from './share-embed';
import { asTest, testDocument } from './test-elements';

beforeEach(() => { vi.stubGlobal('document', testDocument); });
afterEach(() => { vi.unstubAllGlobals(); });

it('points the iframe to the embed page and keeps the link inside its attribute', () => {
  const source = (url: string): string => embedCode(url).split('"')[1]!;
  expect(source('https://site.test/#doc=3.abc')).toBe('https://site.test/embed.html#doc=3.abc');
  expect(source('https://site.test/?a=1&b=2#doc="<script>')).toBe('https://site.test/embed.html?a=1&amp;b=2#doc=%22%3Cscript%3E');
});

it('offers no code while there is no link', () => {
  const embed = createShareEmbed();
  const element = asTest(embed.element);
  embed.show('https://site.test/#doc=3.abc');
  expect(element.find('share-embed-code')!.value).toContain('#doc=3.abc');
  expect(element.find('share-copy-embed')!.disabled).toBe(false);
  embed.show('');
  expect(element.find('share-embed-code')!.value).toBe('');
  expect(element.find('share-copy-embed')!.disabled).toBe(true);
});
