import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({
  fences: new Map<string, number>(),
  claimFails: false,
  released: [] as { documentId: string; instanceId: string; fence: number }[],
}));

vi.mock('./indexeddb', () => ({
  EditOwnershipLostError: class extends Error { name = 'EditOwnershipLostError'; },
  claimEditOwnership: vi.fn(async (_db: unknown, documentId: string) => {
    if (storage.claimFails) throw new Error('claim failed');
    const fence = (storage.fences.get(documentId) ?? 0) + 1;
    storage.fences.set(documentId, fence);
    return fence;
  }),
  releaseEditOwnership: vi.fn(async (_db: unknown, documentId: string, owner: { instanceId: string; fence: number }) => {
    storage.released.push({ documentId, ...owner });
  }),
}));

import { acquireEditOwnership } from './edit-ownership';

/**
 * Exclusive-only LockManager with ifAvailable, steal and waiting with a signal, enough for
 * ownership semantics. `freeDelayMs` frees a lock that long after its holder let go, the way
 * WebKit frees it in another process (#501).
 */
class FakeLocks {
  private held = new Map<string, { abort: (error: unknown) => void }>();
  private waiters = new Map<string, (() => void)[]>();
  freeDelayMs = 0;
  isHeld(name: string): boolean { return this.held.has(name); }
  request(name: string, options: LockOptions, callback: (lock: Lock | null) => unknown): Promise<unknown> {
    if (options.steal && this.held.has(name)) this.steal(name);
    if (options.ifAvailable && this.held.has(name)) return Promise.resolve(callback(null));
    if (options.signal && this.held.has(name)) {
      const signal = options.signal;
      return new Promise((resolve, reject) => {
        const queue = this.waiters.get(name) ?? [];
        const grant = (): void => { signal.removeEventListener('abort', abort); this.request(name, {}, callback).then(resolve, reject); };
        const abort = (): void => {
          queue.splice(queue.indexOf(grant), 1);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', abort);
        queue.push(grant);
        this.waiters.set(name, queue);
      });
    }
    return new Promise((resolve, reject) => {
      const entry = { abort: reject };
      this.held.set(name, entry);
      const free = (): void => {
        if (this.held.get(name) !== entry) return;
        this.held.delete(name);
        this.waiters.get(name)?.shift()?.();
      };
      const freeLater = (): void => { if (this.freeDelayMs) setTimeout(free, this.freeDelayMs); else free(); };
      Promise.resolve(callback({ name, mode: 'exclusive' } as Lock)).then(value => {
        freeLater();
        resolve(value);
      }, error => {
        freeLater();
        reject(error);
      });
    });
  }
  steal(name: string): void {
    const entry = this.held.get(name);
    this.held.delete(name);
    entry?.abort(new DOMException('Lock stolen', 'AbortError'));
  }
}

const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
const LOCK = `typebridge-edit-owner:${DOC}`;
const db = {} as IDBDatabase;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('acquireEditOwnership', () => {
  let locks: FakeLocks;
  beforeEach(() => {
    locks = new FakeLocks();
    storage.fences.clear();
    storage.claimFails = false;
    storage.released = [];
  });
  const acquire = (instanceId: string, onLost = () => undefined) =>
    acquireEditOwnership({ db, locks: locks as unknown as LockManager, documentId: DOC, instanceId, onLost });

  it('a new document claims no IndexedDB fence until its first write', async () => {
    const result = await acquireEditOwnership({ db, locks: locks as unknown as LockManager,
      documentId: DOC, instanceId: 'new', onLost: () => undefined, deferClaim: true });
    if (result.status !== 'acquired') throw new Error('not acquired');
    expect(storage.fences.size).toBe(0);
    expect(result.ownership.peekFence()).toBeUndefined();
    expect(storage.fences.size).toBe(0);
    const [a, b] = await Promise.all([result.ownership.writeFence(), result.ownership.writeFence()]);
    expect(a).toEqual(b); expect(a.fence).toBe(1);
    expect(storage.fences.get(DOC)).toBe(1);
    const peek = result.ownership.peekFence()!;
    peek.fence = 999;
    expect(result.ownership.peekFence()).toEqual({ instanceId: 'new', fence: 1 });
    await result.ownership.release();
    expect(result.ownership.peekFence()).toBeUndefined();
  });
  it('releases a deferred claim that was still in flight when privacy released ownership', async () => {
    const result = await acquireEditOwnership({ db, locks: locks as unknown as LockManager,
      documentId: DOC, instanceId: 'new', onLost: () => undefined, deferClaim: true });
    if (result.status !== 'acquired') throw new Error('not acquired');
    const writing = result.ownership.writeFence();
    const releasing = result.ownership.release();
    const [write] = await Promise.allSettled([writing, releasing]);
    expect(write.status).toBe('rejected');
    expect(storage.released).toEqual([{ documentId: DOC, instanceId: 'new', fence: 1 }]);
  });
  it('closing an unwritten new document leaves no ownership record', async () => {
    const result = await acquireEditOwnership({ db, locks: locks as unknown as LockManager,
      documentId: DOC, instanceId: 'new', onLost: () => undefined, deferClaim: true });
    if (result.status !== 'acquired') throw new Error('not acquired');
    await result.ownership.release();
    expect(storage.fences.size).toBe(0); expect(storage.released).toEqual([]);
  });
  it('leaves clients without Web Locks as readers', async () => {
    await expect(acquireEditOwnership({ db, locks: undefined, documentId: DOC, instanceId: 'a', onLost: () => undefined }))
      .resolves.toEqual({ status: 'unsupported' });
    expect(storage.fences.size).toBe(0);
  });

  it('gives the first window the lock and a fence; a second window is busy and claims nothing', async () => {
    const first = await acquire('a');
    expect(first.status).toBe('acquired');
    if (first.status !== 'acquired') return;
    await expect(first.ownership.writeFence()).resolves.toEqual({ instanceId: 'a', fence: 1 });
    expect(locks.isHeld(LOCK)).toBe(true);
    await expect(acquire('b')).resolves.toEqual({ status: 'busy' });
    expect(storage.fences.get(DOC)).toBe(1);
  });

  it('releases the fence before the lock, then lets the next window acquire a higher fence', async () => {
    const first = await acquire('a');
    if (first.status !== 'acquired') throw new Error('expected acquire');
    await first.ownership.release();
    await first.ownership.release();
    expect(storage.released).toEqual([{ documentId: DOC, instanceId: 'a', fence: 1 }]);
    await flush();
    expect(locks.isHeld(LOCK)).toBe(false);
    const second = await acquire('b');
    if (second.status !== 'acquired') throw new Error('expected acquire');
    await expect(second.ownership.writeFence()).resolves.toEqual({ instanceId: 'b', fence: 2 });
    // A released ownership never hands out credentials again.
    await expect(first.ownership.writeFence()).rejects.toThrow();
  });

  it('reports a taken lock once and does not report a normal release', async () => {
    const lost = vi.fn();
    const first = await acquire('a', lost);
    if (first.status !== 'acquired') throw new Error('expected acquire');
    locks.steal(LOCK);
    await flush();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(first.ownership.peekFence()).toBeUndefined();
    await expect(first.ownership.writeFence()).rejects.toMatchObject({ name: 'EditOwnershipLostError' });

    const quiet = vi.fn();
    const again = await acquire('b', quiet);
    if (again.status !== 'acquired') throw new Error('expected acquire');
    await again.ownership.release();
    await flush();
    expect(quiet).not.toHaveBeenCalled();
  });

  it('keeps the lock when the fence claim fails and claims again before the first write', async () => {
    storage.claimFails = true;
    const first = await acquire('a');
    if (first.status !== 'acquired') throw new Error('expected acquire');
    expect(locks.isHeld(LOCK)).toBe(true);
    await expect(acquire('b')).resolves.toEqual({ status: 'busy' });
    await expect(first.ownership.writeFence()).rejects.toThrow('claim failed');
    storage.claimFails = false;
    await expect(first.ownership.writeFence()).resolves.toEqual({ instanceId: 'a', fence: 1 });
    await first.ownership.release();
    expect(storage.released).toEqual([{ documentId: DOC, instanceId: 'a', fence: 1 }]);
  });

  it('releases without touching storage when no fence was ever claimed', async () => {
    storage.claimFails = true;
    const first = await acquire('a');
    if (first.status !== 'acquired') throw new Error('expected acquire');
    await first.ownership.release();
    await flush();
    expect(storage.released).toEqual([]);
    expect(locks.isHeld(LOCK)).toBe(false);
  });

  it('elects exactly one owner when windows ask at the same time', async () => {
    const results = await Promise.all(['a', 'b', 'c'].map(id => acquire(id)));
    expect(results.filter(r => r.status === 'acquired')).toHaveLength(1);
    expect(results.filter(r => r.status === 'busy')).toHaveLength(2);
    expect(storage.fences.get(DOC)).toBe(1);
  });

  it('steals a held lock when steal is requested (#175 suspended owner)', async () => {
    const lost = vi.fn();
    const first = await acquire('a', lost);
    if (first.status !== 'acquired') throw new Error('expected acquire');
    const second = await acquireEditOwnership({
      db, locks: locks as unknown as LockManager, documentId: DOC, instanceId: 'b',
      onLost: () => undefined, steal: true,
    });
    await flush();
    expect(lost).toHaveBeenCalledTimes(1);
    expect(first.ownership.peekFence()).toBeUndefined();
    expect(second.status).toBe('acquired');
    if (second.status !== 'acquired') return;
    await expect(second.ownership.writeFence()).resolves.toEqual({ instanceId: 'b', fence: 2 });
  });

  it('waits for a lock the owner released but the browser frees a moment later (#501)', async () => {
    locks.freeDelayMs = 50;
    const first = await acquire('a');
    if (first.status !== 'acquired') throw new Error('not acquired');
    await first.ownership.release();
    expect(locks.isHeld(LOCK)).toBe(true);
    expect((await acquire('b')).status).toBe('busy');
    const waited = await acquireEditOwnership({ db, locks: locks as unknown as LockManager,
      documentId: DOC, instanceId: 'b', onLost: () => undefined, waitMs: 1_000 });
    expect(waited.status).toBe('acquired');
    if (waited.status !== 'acquired') return;
    await expect(waited.ownership.writeFence()).resolves.toEqual({ instanceId: 'b', fence: 2 });
  });

  it('stays busy after the wait when the lock is still held', async () => {
    vi.useFakeTimers();
    try {
      const onLost = vi.fn();
      const first = await acquire('a');
      expect(first.status).toBe('acquired');
      const waiting = acquireEditOwnership({ db, locks: locks as unknown as LockManager,
        documentId: DOC, instanceId: 'b', onLost, waitMs: 1_000 });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(waiting).resolves.toEqual({ status: 'busy' });
      expect(storage.fences.get(DOC)).toBe(1);
      if (first.status === 'acquired') await first.ownership.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(locks.isHeld(LOCK)).toBe(false);
      expect(onLost).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});
