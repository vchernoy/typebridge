import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SHARE_LINK_WARN_CHARS } from '../editor/share-link';
import { TOO_LARGE_TEXT } from './share-content';
import { createShareFullLink } from './share-full-link';
import { asTest, testDocument, type TestElement } from './test-elements';

beforeEach(() => {
  vi.stubGlobal('document', testDocument);
  vi.stubGlobal('navigator', {});
});
afterEach(() => { vi.unstubAllGlobals(); });

const LONG = 'https://site.test/#doc=' + 'a'.repeat(SHARE_LINK_WARN_CHARS);

it('empties the field and holds Copy link while the link is made again, and says what came of it', async () => {
  const links: (string | undefined)[] = [LONG, undefined];
  const changes: string[] = [];
  const full = createShareFullLink({ first: 'first', make: async () => links.shift(), title: '', onChange: (url) => { changes.push(url); } });
  const panel = asTest(full.panel);
  const field = panel.find('share-url') as TestElement;
  const state = () => ({ url: field.value, hint: field.placeholder, held: panel.find('share-copy')!.disabled, note: panel.textContent.replace('Copy link', '') });
  expect(state()).toEqual({ url: 'first', hint: '', held: false, note: '' });
  full.remake();
  expect(state()).toMatchObject({ url: '', hint: 'Updating link…', held: true });
  await new Promise((resolve) => setTimeout(resolve));
  expect(state()).toMatchObject({ url: LONG, held: false, note: expect.stringContaining('This link is long.') });
  full.remake();
  await new Promise((resolve) => setTimeout(resolve));
  expect(state()).toEqual({ url: '', hint: '', held: true, note: TOO_LARGE_TEXT });
  expect(changes.filter((url, index) => url !== changes[index - 1])).toEqual(['first', '', LONG, '']);
});
