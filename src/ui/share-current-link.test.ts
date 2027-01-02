import { expect, it } from 'vitest';
import { createCurrentShareLink, type ShareLinkState } from './share-current-link';

function setup(first = 'first') {
  const shown: ShareLinkState[] = [];
  const answers: { resolve: (url: string | undefined) => void; reject: () => void }[] = [];
  const link = createCurrentShareLink(first, () => new Promise((resolve, reject) => { answers.push({ resolve, reject }); }), (state) => { shown.push(state); });
  const answer = async (request: number, url?: string): Promise<void> => { answers[request]!.resolve(url); await Promise.resolve(); };
  const fail = async (request: number): Promise<void> => { answers[request]!.reject(); await Promise.resolve(); };
  return { link, shown, answer, fail };
}

it('has no link while it is made again', async () => {
  const { link, shown, answer } = setup();
  expect(link.url()).toBe('first');
  link.remake();
  expect(link.url()).toBe('');
  await answer(0, 'second');
  expect(link.url()).toBe('second');
  expect(shown).toEqual([{ kind: 'ready', url: 'first' }, { kind: 'updating' }, { kind: 'ready', url: 'second' }]);
});

it('takes the latest request only, whichever answers first (#247)', async () => {
  const { link, shown, answer } = setup();
  link.remake();
  link.remake();
  await answer(0, 'stale');
  expect(link.url()).toBe('');
  await answer(1, 'latest');
  expect(link.url()).toBe('latest');
  link.remake();
  link.remake();
  await answer(3, 'newest');
  await answer(2, 'stale');
  expect(link.url()).toBe('newest');
  expect(shown.filter((state) => state.kind === 'ready').map((state) => state.url)).toEqual(['first', 'latest', 'newest']);
});

it('has no link for a document that became too large, and recovers', async () => {
  const { link, shown, answer } = setup();
  link.remake();
  await answer(0);
  expect(link.url()).toBe('');
  expect(shown.at(-1)).toEqual({ kind: 'too-large' });
  link.remake();
  await answer(1, 'smaller');
  expect(link.url()).toBe('smaller');
});

it('says that making the link failed, and can make it again (#808)', async () => {
  const { link, shown, answer, fail } = setup();
  link.remake();
  await fail(0);
  expect(link.url()).toBe('');
  expect(shown.at(-1)).toEqual({ kind: 'failed' });
  link.remake();
  expect(shown.at(-1)).toEqual({ kind: 'updating' });
  await answer(1, 'second');
  expect(link.url()).toBe('second');
});

it('ignores the failure of a request that is not the latest', async () => {
  const { link, shown, answer, fail } = setup();
  link.remake();
  link.remake();
  await fail(0);
  expect(shown.at(-1)).toEqual({ kind: 'updating' });
  await answer(1, 'latest');
  expect(link.url()).toBe('latest');
});

it('starts as failed without a first link', () => {
  const { link, shown } = setup('');
  expect(link.url()).toBe('');
  expect(shown).toEqual([{ kind: 'failed' }]);
});

it('shows nothing more once the dialog is closed', async () => {
  const { link, shown, answer, fail } = setup();
  link.remake();
  link.remake();
  link.cancel();
  await answer(0, 'late');
  await fail(1);
  expect(link.url()).toBe('');
  expect(shown.at(-1)).toEqual({ kind: 'updating' });
});
