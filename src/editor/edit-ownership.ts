import { claimEditOwnership, EditOwnershipLostError, releaseEditOwnership, type WriteFence } from './indexeddb';
import { editOwnerLockName, mayAcquireEditOwnership } from '../view/ownership';

/** Held editing ownership of one document: the Web Lock plus the fence claimed under it (#159 W4). */
export type EditOwnership = {
  readonly documentId: string;
  /**
   * Credentials for the IndexedDB write gate. Saved documents claim on acquire; new documents
   * defer the claim until this first write. Failed claims retry here, still under the lock. Rejects with
   * EditOwnershipLostError after release or loss.
   */
  writeFence(): Promise<WriteFence>;
  /** Read held credentials only; never claims a deferred fence or writes storage. */
  peekFence(): WriteFence | undefined;
  /** Give up the fence, then the lock. Safe to call more than once. */
  release(): Promise<void>;
};

export type AcquireResult =
  | { status: 'acquired'; ownership: EditOwnership }
  /** Another window holds the lock. Never waited for or stolen. */
  | { status: 'busy' }
  /** No Web Locks: this client stays a reader (ADR mixed-ownership rule). */
  | { status: 'unsupported' };

/**
 * Try to become the editing owner of `documentId`. By default never waits or steals
 * (`ifAvailable: true`). Pass `steal: true` only for #175 suspended-owner handoff, and `waitMs`
 * only when the owner has already said it released the lock (#501).
 * `onLost` runs if the browser takes the lock away while this window still holds it.
 * Rejects only when the lock request itself fails.
 */
export function acquireEditOwnership(options: {
  db: IDBDatabase;
  locks: LockManager | undefined;
  documentId: string;
  instanceId: string;
  onLost: () => void;
  /** Take the lock from a suspended/unresponsive owner (#175 step 4). */
  steal?: boolean;
  /**
   * Wait up to this long for a lock the previous owner has released but the browser may not have
   * freed yet (#501). Ignored with `steal`. Still busy after the wait if someone else holds it.
   */
  waitMs?: number;
  /** A never-saved document reserves only the in-memory lock until its first write. */
  deferClaim?: boolean;
}): Promise<AcquireResult> {
  const { db, locks, documentId, instanceId, onLost, steal = false, waitMs = 0 } = options;
  if (!mayAcquireEditOwnership(locks !== undefined) || !locks) return Promise.resolve({ status: 'unsupported' });
  return new Promise<AcquireResult>((resolve, reject) => {
    let granted = false;
    let released = false;
    let fence: WriteFence | undefined;
    let claiming: Promise<WriteFence> | undefined;
    let letGo!: () => void;
    const held = new Promise<void>(done => { letGo = done; });
    const claim = async (): Promise<WriteFence> => {
      fence = { instanceId, fence: await claimEditOwnership(db, documentId, instanceId, Date.now()) };
      return fence;
    };
    const ownership: EditOwnership = {
      documentId,
      peekFence: () => !released && fence ? { ...fence } : undefined,
      async writeFence() {
        if (released) throw new EditOwnershipLostError();
        const current = fence ?? await (claiming ??= claim().finally(() => { claiming = undefined; }));
        if (released) throw new EditOwnershipLostError();
        return current;
      },
      async release() {
        if (released) return;
        released = true;
        try {
          if (claiming) await claiming.catch(() => undefined);
          if (fence) await releaseEditOwnership(db, documentId, fence, Date.now());
        }
        catch { /* The next owner's claim raises the fence anyway. */ }
        finally { letGo(); }
      },
    };
    const waiting = !steal && waitMs > 0 ? new AbortController() : undefined;
    const waitTimer = waiting ? setTimeout(() => { waiting.abort(); }, waitMs) : undefined;
    const lockOptions: LockOptions = steal ? { steal: true } : waiting ? { signal: waiting.signal } : { ifAvailable: true };
    locks.request(editOwnerLockName(documentId), lockOptions, async lock => {
      clearTimeout(waitTimer);
      if (!lock) { resolve({ status: 'busy' }); return; }
      // Claiming now invalidates any stale owner's fence; a failed claim is retried before the first write.
      try { if (!options.deferClaim) await claim(); } catch { /* writeFence() claims again. */ }
      granted = true;
      resolve({ status: 'acquired', ownership });
      await held;
    }).then(() => undefined, error => {
      clearTimeout(waitTimer);
      // The wait ran out before the lock was granted: someone still holds it.
      if (!granted && waiting?.signal.aborted) resolve({ status: 'busy' });
      else if (!granted) reject(error);
      else if (!released) { released = true; letGo(); onLost(); }
    });
  });
}
