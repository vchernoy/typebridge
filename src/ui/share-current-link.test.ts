import { expect, it } from 'vitest';
import { createCurrentShareLink, type ShareLinkState } from './share-current-link';

function setup() {
  const shown: ShareLinkState[] = [];
  const answers: ((url: string | undefined) => void)[] = [];
  const link = createCurrentShareLink('first', () => new Promise((resolve) => { answers.push(resolve); }), (state) => { shown.push(state); });
  const answer = async (request: number, url?: string): Promise<void> => { answers[request]!(url); await Promise.resolve(); };
  return { link, shown, answer };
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

it('shows nothing more once the dialog is closed', async () => {
  const { link, shown, answer } = setup();
  link.remake();
  link.cancel();
  await answer(0, 'late');
  expect(link.url()).toBe('');
  expect(shown.at(-1)).toEqual({ kind: 'updating' });
});
