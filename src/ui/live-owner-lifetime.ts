/**
 * Live Share owner controls: how long they may act. They end once: when the person closes them,
 * their page goes away, or the account is locked, signed out or unlocked anew. Then the link is
 * forgotten, dialogs and requests are aborted, and late answers go no further.
 */
import type { LiveOwnerAccount } from '../account/live-share-owner';
import { unlockStamp } from '../account/unlock-identity';

export type LiveOwnerLifetimeDeps = {
  account: Pick<LiveOwnerAccount, 'unlocked' | 'use' | 'onChange'>;
  /** The unlock these controls belong to. A later one of the same account doesn't continue them. */
  unlock: NonNullable<ReturnType<typeof unlockStamp>>;
  enabled: () => boolean;
  /** The page that installed the controls ends them. */
  signal: AbortSignal;
  /** First at the end: forgets the link and the selected copy. */
  forget: () => void;
  /** Last at the end: takes the controls off the page. */
  remove: () => void;
};

export type LiveOwnerLifetime = {
  /** Aborted at the end; for the dialogs and requests. */
  signal: AbortSignal;
  active: () => boolean;
  /** Throws after the end. Called after every await, before its answer is used. */
  ensure: () => void;
  /** The person uses the controls: puts off the account's idle lock. False when the unlock is another one. */
  use: () => boolean;
  /** Starts to follow the account and the page. False when it is over already, and then it has ended. */
  start: () => boolean;
  end: () => void;
};

export function createLiveOwnerLifetime(deps: LiveOwnerLifetimeDeps): LiveOwnerLifetime {
  const { account, unlock } = deps;
  const life = new AbortController();
  let ended = false;
  let unsubscribe: (() => void) | undefined;

  const active = (): boolean => !ended && deps.enabled() && !life.signal.aborted && !deps.signal.aborted &&
    unlockStamp(account.unlocked) === unlock;
  const end = (): void => {
    if (ended) return;
    ended = true;
    deps.forget();
    life.abort();
    deps.signal.removeEventListener('abort', end);
    unsubscribe?.();
    deps.remove();
  };

  return {
    signal: life.signal,
    active,
    ensure: () => { if (!active()) throw new Error('Owner controls unavailable'); },
    use: () => unlockStamp(account.use()) === unlock,
    start: () => {
      unsubscribe = account.onChange(state => {
        if (state.kind !== 'unlocked' || unlockStamp(account.unlocked) !== unlock) end();
      });
      deps.signal.addEventListener('abort', end, { once: true });
      if (active()) return true;
      end();
      return false;
    },
    end,
  };
}
