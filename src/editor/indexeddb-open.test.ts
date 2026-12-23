import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDraftDatabase, SLOW_OPEN_MS } from './indexeddb';

type OpenRequest = Record<'onupgradeneeded' | 'onsuccess' | 'onerror' | 'onblocked', (event?: unknown) => void>
  & { result: { close: () => void; objectStoreNames: { contains: () => boolean }; deleteObjectStore: () => void }; error?: Error; transaction: unknown };
let request: OpenRequest;

beforeEach(() => {
  vi.useFakeTimers();
  request = {
    result: { close: vi.fn(), objectStoreNames: { contains: () => true }, deleteObjectStore: () => {} },
    transaction: { objectStore: () => ({ clear: () => {} }) },
  } as unknown as OpenRequest;
  vi.stubGlobal('indexedDB', { open: () => request });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('says once that an open is slow, and a late success still opens (#441)', async () => {
  const slow = vi.fn();
  const opening = openDraftDatabase(undefined, slow);
  vi.advanceTimersByTime(SLOW_OPEN_MS - 1);
  expect(slow).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(slow).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(SLOW_OPEN_MS * 10);
  expect(slow).toHaveBeenCalledOnce();
  request.onsuccess();
  await expect(opening).resolves.toBe(request.result);
  expect(request.result.close).not.toHaveBeenCalled();
});

it('says nothing after an open that finished, failed or started to upgrade in time', async () => {
  for (const event of ['onsuccess', 'onerror', 'onupgradeneeded'] as const) {
    const slow = vi.fn();
    const opening = openDraftDatabase(undefined, slow);
    opening.catch(() => {});
    request[event]({ oldVersion: 6 });
    vi.advanceTimersByTime(SLOW_OPEN_MS * 2);
    expect(slow, event).not.toHaveBeenCalled();
  }
});

it('leaves a blocked upgrade as it is: an error, and a late connection is closed', async () => {
  const slow = vi.fn();
  const opening = openDraftDatabase(undefined, slow);
  request.onblocked();
  await expect(opening).rejects.toThrow('Database upgrade blocked. Close other TypeBridge tabs, then reload.');
  vi.advanceTimersByTime(SLOW_OPEN_MS * 2);
  expect(slow).not.toHaveBeenCalled();
  request.onsuccess();
  expect(request.result.close).toHaveBeenCalledOnce();
});
