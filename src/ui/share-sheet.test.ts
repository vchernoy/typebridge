import { beforeEach, expect, it, vi } from 'vitest';
import { askConfirmChoice, type ConfirmChoiceOptions } from './confirm-dialog';
import { createShareSheet, type ShareSheet } from './share-sheet';

vi.mock('./confirm-dialog', () => ({ askConfirmChoice: vi.fn() }));

const settle = () => new Promise((resolve) => setTimeout(resolve));
let events: string[];
let close: () => void;

beforeEach(() => {
  events = [];
  vi.mocked(askConfirmChoice).mockReset().mockImplementation((options: ConfirmChoiceOptions) => new Promise((resolve) => {
    events.push('open');
    const end = (how: string) => { events.push(how); resolve(false); };
    close = () => end('closed');
    options.signal?.addEventListener('abort', () => end('released'));
    options.onOpen?.();
  }));
});

function setup(current?: () => boolean) {
  const sheet = createShareSheet({ content: {} as HTMLElement, returnFocus: () => ({}) as HTMLElement, current });
  const done = sheet.open(() => { events.push('clean up'); }).then(() => { events.push('done'); }, () => { events.push('failed'); });
  return { sheet, done };
}
const signIn = (sheet: ShareSheet, answer: Promise<void> = Promise.resolve()): void => {
  sheet.requestSignIn(async () => {
    events.push('signing in');
    await answer;
    return () => { events.push('report'); };
  });
};

it('is done when the person closes it', async () => {
  const { done } = setup();
  close();
  await done;
  expect(events).toEqual(['open', 'closed', 'clean up', 'done']);
});

it('makes way for the sign-in prompts, each time, and reports once it is back', async () => {
  const { sheet, done } = setup();
  signIn(sheet);
  await settle();
  signIn(sheet);
  await settle();
  close();
  await done;
  const round = ['released', 'signing in', 'open', 'report'];
  expect(events).toEqual(['open', ...round, ...round, 'closed', 'clean up', 'done']);
});

it('does not come back when the page shows something else after signing in', async () => {
  let current = true;
  let signedIn!: () => void;
  const { sheet, done } = setup(() => current);
  signIn(sheet, new Promise((resolve) => { signedIn = resolve; }));
  await settle();
  current = false;
  signedIn();
  await done;
  expect(events).toEqual(['open', 'released', 'signing in', 'clean up', 'done']);
});

it('ends and cleans up when the sign-in fails unexpectedly', async () => {
  const { sheet, done } = setup();
  signIn(sheet, Promise.reject(new Error('unexpected')));
  await done;
  expect(events.slice(-2)).toEqual(['clean up', 'failed']);
});
