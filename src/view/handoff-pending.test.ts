import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HANDOFF_YIELD_TIMEOUT_MS, type BufferedInsert } from './handoff';
import { createPendingHandoff } from './handoff-pending';

const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
const OTHER = 'b1b2c3d4-e5f6-4789-a012-3456789abcde';
const key = (text: string): BufferedInsert => ({ kind: 'type', text });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('knows which request is in flight', () => {
  const pending = createPendingHandoff();
  expect(pending.active()).toBe(false);
  expect(pending.isCurrent('')).toBe(false);

  const first = pending.begin(DOC);
  expect(pending.active()).toBe(true);
  expect(pending.isCurrent(first)).toBe(true);
  expect(pending.target()).toEqual({ requestId: first, documentId: DOC });

  pending.end();
  expect(pending.isCurrent(first)).toBe(false);
  const second = pending.begin(OTHER);
  expect(second).not.toBe(first);
  expect(pending.isCurrent(first)).toBe(false);
});

it('returns the held input in order, once', () => {
  const pending = createPendingHandoff();
  const first = [key('a')];
  const requestId = pending.begin(DOC, first);
  pending.hold(key('b'));
  expect(pending.end()).toEqual({ requestId, documentId: DOC, held: [key('a'), key('b')], paused: false });
  expect(first).toEqual([key('a')]);
  expect(pending.active()).toBe(false);

  pending.begin(DOC);
  expect(pending.end().held).toEqual([]);
});

it('reports that no answer came, if the request is still in flight', () => {
  const pending = createPendingHandoff();
  const onTimeout = vi.fn();
  pending.begin(DOC);
  pending.waitForAnswer(onTimeout);
  vi.advanceTimersByTime(HANDOFF_YIELD_TIMEOUT_MS - 1);
  expect(onTimeout).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(onTimeout).toHaveBeenCalledOnce();
});

it.each([
  ['the request ended', (pending: ReturnType<typeof createPendingHandoff>) => { pending.end(); }],
  ['the owner yielded', (pending: ReturnType<typeof createPendingHandoff>) => { pending.beginTakeover(); }],
  ['Edit here was offered', (pending: ReturnType<typeof createPendingHandoff>) => { pending.pause(); }],
  ['a newer request replaced it', (pending: ReturnType<typeof createPendingHandoff>) => { pending.begin(DOC); }],
])('reports nothing when %s', (_name, change) => {
  const pending = createPendingHandoff();
  const onTimeout = vi.fn();
  pending.begin(DOC);
  pending.waitForAnswer(onTimeout);
  change(pending);
  vi.advanceTimersByTime(HANDOFF_YIELD_TIMEOUT_MS);
  expect(onTimeout).not.toHaveBeenCalled();
});

it('holds input while it is paused, and resumes the same request once', () => {
  const pending = createPendingHandoff();
  const requestId = pending.begin(DOC, [key('a')]);
  expect(pending.resume(DOC)).toBe(false);
  pending.pause();
  pending.hold(key('b'));
  expect(pending.resume(OTHER)).toBe(false);
  expect(pending.resume(DOC)).toBe(true);
  expect(pending.resume(DOC)).toBe(false);
  expect(pending.end()).toEqual({ requestId, documentId: DOC, held: [key('a'), key('b')], paused: false });
});

it('waits for Edit here no more once the takeover begins, until the next request (#812)', () => {
  const pending = createPendingHandoff();
  const requestId = pending.begin(DOC);
  pending.pause();
  expect(pending.takingOver()).toBe(false);
  pending.beginTakeover();
  expect(pending.takingOver()).toBe(true);
  expect(pending.isCurrent(requestId)).toBe(true);
  expect(pending.resume(DOC)).toBe(false);
  pending.end();
  expect(pending.takingOver()).toBe(false);
  pending.beginTakeover();
  pending.begin(DOC);
  expect(pending.takingOver()).toBe(false);
});

it('says that it ended while paused, and the next request is not paused', () => {
  const pending = createPendingHandoff();
  pending.begin(DOC);
  pending.pause();
  expect(pending.end().paused).toBe(true);
  pending.begin(DOC);
  expect(pending.resume(DOC)).toBe(false);
});
