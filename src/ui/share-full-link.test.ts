import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SHARE_LINK_WARN_CHARS } from '../editor/share-link';
import { TOO_LARGE_TEXT } from './share-content';
import { createShareFullLink, type ShareFullLink } from './share-full-link';
import { asTest, testDocument } from './test-elements';

beforeEach(() => {
  vi.stubGlobal('document', testDocument);
  vi.stubGlobal('navigator', {});
});
afterEach(() => { vi.unstubAllGlobals(); });

const settled = () => new Promise((resolve) => setTimeout(resolve));
const LONG = 'https://site.test/#doc=' + 'a'.repeat(SHARE_LINK_WARN_CHARS);

/** What the panel shows: the link, the hint in the empty field, whether Copy link is held and Try again is offered, and the note. */
function shownIn({ panel }: ShareFullLink) {
  const part = (id: string) => asTest(panel).find(id)!;
  const field = part('share-url');
  return { url: field.value, hint: field.placeholder, held: part('share-copy').disabled, retry: !part('share-retry').hidden, note: asTest(panel).findClass('share-status')!.textContent };
}

it('empties the field and holds Copy link while the link is made again, and says what came of it', async () => {
  const links: (string | undefined)[] = [LONG, undefined];
  const changes: string[] = [];
  const full = createShareFullLink({ first: 'first', make: async () => links.shift(), title: '', onChange: (url) => { changes.push(url); } });
  const state = () => shownIn(full);
  expect(state()).toEqual({ url: 'first', hint: '', held: false, retry: false, note: '' });
  full.remake();
  expect(state()).toMatchObject({ url: '', hint: 'Updating link…', held: true });
  await settled();
  expect(state()).toMatchObject({ url: LONG, held: false, note: expect.stringContaining('This link is long.') });
  full.remake();
  await settled();
  expect(state()).toEqual({ url: '', hint: '', held: true, retry: false, note: TOO_LARGE_TEXT });
  expect(changes.filter((url, index) => url !== changes[index - 1])).toEqual(['first', '', LONG, '']);
});

it('says that making the link failed, and makes it again on Try again (#808)', async () => {
  const makes = [async () => { throw new Error('first'); }, async () => { throw new Error('second'); }, async () => 'made'];
  const full = createShareFullLink({ first: 'first', make: () => makes.shift()!(), title: '', onChange: () => {} });
  const retry = asTest(full.panel).find('share-retry')!;
  const state = () => shownIn(full);
  full.remake();
  await settled();
  const failed = { url: '', hint: '', held: true, retry: true, note: 'The link could not be made right now. Try again, or export the document as a file.' };
  expect(state()).toEqual(failed);

  const focused = vi.fn();
  asTest(full.panel).find('share-url')!.addEventListener('focus', focused);
  retry.dispatchEvent(new Event('click'));
  // The button is gone while the link is made, so the focus is already in the field.
  expect(focused).toHaveBeenCalledOnce();
  // The note is emptied, so a screen reader hears that it failed again.
  expect(state()).toEqual({ url: '', hint: 'Updating link…', held: true, retry: false, note: '' });
  await settled();
  expect(state()).toEqual(failed);
  retry.dispatchEvent(new Event('click'));
  await settled();
  expect(state()).toEqual({ url: 'made', hint: '', held: false, retry: false, note: '' });
});
