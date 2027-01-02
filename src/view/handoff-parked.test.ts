import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HANDOFF_CONFIRM_TIMEOUT_MS } from './handoff';
import { createParkedHandoff } from './handoff-parked';

const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
const OTHER = 'b1b2c3d4-e5f6-4789-a012-3456789abcde';

function setup() {
  const discardParkedText = vi.fn(async () => undefined);
  const recoverParkedOwnership = vi.fn(async () => undefined);
  const parked = createParkedHandoff({ discardParkedText, recoverParkedOwnership });
  return { parked, discardParkedText, recoverParkedOwnership };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('replaces the text only once the takeover is confirmed', () => {
  const { parked, discardParkedText, recoverParkedOwnership } = setup();
  parked.begin('req-1', DOC);
  expect(parked.documentId()).toBe(DOC);
  expect(discardParkedText).not.toHaveBeenCalled();
  parked.confirm('req-1', true);
  parked.confirm('req-1', true);
  expect(discardParkedText).toHaveBeenCalledExactlyOnceWith(DOC);
  expect(parked.documentId()).toBe('');
  expect(vi.getTimerCount()).toBe(0);
  expect(recoverParkedOwnership).not.toHaveBeenCalled();
});

it('takes editing back once when the takeover fails', () => {
  const { parked, discardParkedText, recoverParkedOwnership } = setup();
  parked.begin('req-1', DOC);
  parked.confirm('req-1', false);
  vi.advanceTimersByTime(HANDOFF_CONFIRM_TIMEOUT_MS);
  expect(recoverParkedOwnership).toHaveBeenCalledExactlyOnceWith(DOC);
  expect(discardParkedText).not.toHaveBeenCalled();
});

it('takes editing back when nobody confirms in time, and ignores a later confirmation', () => {
  const { parked, discardParkedText, recoverParkedOwnership } = setup();
  parked.begin('req-1', DOC);
  vi.advanceTimersByTime(HANDOFF_CONFIRM_TIMEOUT_MS - 1);
  expect(recoverParkedOwnership).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(recoverParkedOwnership).toHaveBeenCalledExactlyOnceWith(DOC);
  parked.confirm('req-1', true);
  expect(discardParkedText).not.toHaveBeenCalled();
});

it('ignores the confirmation of another request', () => {
  const { parked, discardParkedText, recoverParkedOwnership } = setup();
  parked.confirm('', true);
  parked.begin('req-2', DOC);
  parked.confirm('req-1', true);
  parked.confirm('req-1', false);
  expect(discardParkedText).not.toHaveBeenCalled();
  expect(recoverParkedOwnership).not.toHaveBeenCalled();
  expect(parked.documentId()).toBe(DOC);
});

it('waits for the whole time again when another yield is parked', () => {
  const { parked, recoverParkedOwnership } = setup();
  parked.begin('req-1', DOC);
  vi.advanceTimersByTime(HANDOFF_CONFIRM_TIMEOUT_MS - 1);
  parked.begin('req-2', OTHER);
  vi.advanceTimersByTime(HANDOFF_CONFIRM_TIMEOUT_MS - 1);
  expect(recoverParkedOwnership).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(recoverParkedOwnership).toHaveBeenCalledExactlyOnceWith(OTHER);
});

it('recover takes editing back at once, and only when something is parked', () => {
  const { parked, recoverParkedOwnership } = setup();
  parked.recover();
  expect(recoverParkedOwnership).not.toHaveBeenCalled();
  parked.begin('req-1', DOC);
  parked.recover();
  expect(recoverParkedOwnership).toHaveBeenCalledExactlyOnceWith(DOC);
  expect(vi.getTimerCount()).toBe(0);
});

it('forget leaves the text alone', () => {
  const { parked, discardParkedText, recoverParkedOwnership } = setup();
  parked.begin('req-1', DOC);
  parked.forget();
  vi.advanceTimersByTime(HANDOFF_CONFIRM_TIMEOUT_MS);
  parked.confirm('req-1', true);
  expect(discardParkedText).not.toHaveBeenCalled();
  expect(recoverParkedOwnership).not.toHaveBeenCalled();
});
