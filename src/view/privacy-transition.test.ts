import { expect, it } from 'vitest';
import { createPrivacyTransition } from './privacy-transition';

it('opens the gate when the change ends', async () => {
  const transition = createPrivacyTransition();
  expect(transition.gate()).toBeUndefined();
  transition.begin();
  expect(transition.active()).toBe(true);
  const seen: string[] = [];
  const waiting = transition.gate()!.then(() => { seen.push('open'); });
  await Promise.resolve();
  expect(seen).toEqual([]);
  transition.end();
  expect(transition.active()).toBe(false);
  expect(transition.gate()).toBeUndefined();
  await waiting;
  expect(seen).toEqual(['open']);
});

it.each([
  ['the value being applied', true, [true], undefined],
  ['the opposite value', true, [false], false],
  ['the opposite value, taken back', true, [false, true], undefined],
  ['the last of several', true, [false, true, false], false],
  ['any value during a document change', undefined, [true], true],
  ['the last value during a document change', undefined, [true, false], false],
] as const)('applies afterwards: %s', (_name, applying, arrived, queued) => {
  const transition = createPrivacyTransition();
  transition.begin(applying);
  for (const sessionOn of arrived) transition.queueSession(sessionOn);
  transition.end();
  expect(transition.takeQueuedSession()).toBe(queued);
  expect(transition.takeQueuedSession()).toBeUndefined();
});
