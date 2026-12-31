import { expect, it } from 'vitest';
import { isCycleKey, nextWindowId } from './window-cycle';

const key = (event: Partial<KeyboardEvent>): KeyboardEvent => ({ key: 'F6', ...event }) as KeyboardEvent;

it('isCycleKey takes F6 and Shift+F6, once and not already handled', () => {
  expect(isCycleKey(key({}))).toBe(true);
  expect(isCycleKey(key({ shiftKey: true }))).toBe(true);
  for (const other of [{ key: 'F5' }, { altKey: true }, { ctrlKey: true }, { metaKey: true }, { isComposing: true }, { repeat: true }, { defaultPrevented: true }]) {
    expect(isCycleKey(key(other)), JSON.stringify(other)).toBe(false);
  }
});

it('nextWindowId goes round in both directions', () => {
  const order = ['main', 'w2', 'w3'];
  expect(['main', 'w2', 'w3'].map(id => nextWindowId(order, id, false))).toEqual(['w2', 'w3', 'main']);
  expect(['main', 'w2', 'w3'].map(id => nextWindowId(order, id, true))).toEqual(['w3', 'main', 'w2']);
  // The active window may just have closed.
  expect(nextWindowId(order, 'w9', false)).toBe('main');
});
