/**
 * The page's account (#435): who is signed in, whether the account's encryption is set up, and
 * the unlocked master key while this page is open. The UI reads `state` and calls the actions;
 * every action that talks to the server starts from something the person did. The master key
 * is kept in memory only: closing or reloading the page locks the account again, and so does an
 * hour without account use (#448).
 */
import { unlockStamp } from './unlock-identity';
import { ACCOUNT_API, AccountClient, AccountError, ConflictError } from './client';
import { createSignIn, type SignInProvider } from './sign-in';
import { browserPasskeys, type PasskeyProvider } from './passkey';
import type { UnlockMethod } from './keys';
import type { ShortExpiry } from '../editor/short-link';
import {
  AlreadySetUpError,
  commitRotation,
  commitSetUp,
  prepareRotation,
  prepareSetUp,
  removeUnlockMethod,
  setPasskey,
  unlock,
  unlockWithPasskey,
  type PendingRotation,
  type PendingSetUp,
  type Unlocked,
  type UnlockProof,
} from './session';

export type AccountState =
  | { kind: 'signed-out' }
  /** Signed in, but this user is not on the invite list. */
  | { kind: 'not-invited' }
  /** Signed in; encryption is not set up yet. */
  | { kind: 'needs-setup' }
  /** `idle`: it has just locked itself after IDLE_LOCK_MS without account use. */
  | { kind: 'locked'; methods: UnlockMethod[]; idle?: true }
  | { kind: 'unlocked'; methods: UnlockMethod[] };

/**
 * The key is forgotten this long after the last account use: unlocking, listing, opening or
 * saving a document, or changing an unlock method. Typing does not count.
 */
export const IDLE_LOCK_MS = 60 * 60 * 1000;

/** The action needs the master key, and the account is locked. */
export class AccountLockedError extends Error {
  constructor() {
    super('The account is locked');
    this.name = 'AccountLockedError';
  }
}

/** Optional local-only cancellation for an explicitly isolated unlock UI. */
export type UnlockGuard = { signal: AbortSignal; allowed?: () => boolean };

export class Account {
  readonly client: AccountClient;
  private current: AccountState = { kind: 'signed-out' };
  private key: Unlocked | null = null;
  private lastUse = 0;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * A set-up whose write has not succeeded yet; kept so a retry uses the same key and code, but
   * no longer than IDLE_LOCK_MS after the last attempt (#621).
   */
  private pending: PendingSetUp | null = null;
  private pendingSince = 0;
  private pendingTimer: ReturnType<typeof setTimeout> | undefined;
  /** A master key replacement whose write has not succeeded yet, kept like `pending` (#447). */
  private rotation: PendingRotation | null = null;
  /** The plan's short-link expiries, read once per sign-in (#435). */
  private limits: Promise<ShortExpiry[]> | null = null;
  private readonly listeners = new Set<(state: AccountState) => void>();

  constructor(
    private readonly signIn: SignInProvider,
    api: string,
    fetchImpl?: typeof fetch,
    readonly passkeys: PasskeyProvider = browserPasskeys,
  ) {
    this.client = new AccountClient(api, signIn.token, fetchImpl);
  }

  get state(): AccountState {
    return this.current;
  }

  /** The master key while unlocked on this page. Reading it does not count as use. */
  get unlocked(): Unlocked | null {
    this.checkIdle();
    return this.key;
  }

  /**
   * Forgets the key, and an unfinished set-up, once their time is over. A sleeping device or tab
   * delays the timers, so this compares the clock: when either is needed and when the page wakes.
   */
  checkIdle(): void {
    if (this.key && Date.now() - this.lastUse >= IDLE_LOCK_MS) this.lockIdle();
    if (this.pending && Date.now() - this.pendingSince >= IDLE_LOCK_MS) this.setPending(null);
    if (this.rotation && Date.now() - this.pendingSince >= IDLE_LOCK_MS) this.rotation = null;
  }

  /** The master key for an account action, which starts the hour again; null while locked. */
  use(): Unlocked | null {
    const key = this.unlocked;
    if (key) this.keep(key);
    return key;
  }

  private keep(key: Unlocked): void {
    this.key = key;
    this.lastUse = Date.now();
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.lockIdle(), IDLE_LOCK_MS);
  }

  /** A set-up and a key replacement are both forgotten an hour after their last attempt. */
  private setPending(pending: PendingSetUp | null, rotation: PendingRotation | null = null): void {
    this.pending = pending;
    this.rotation = rotation;
    clearTimeout(this.pendingTimer);
    if (!pending && !rotation) return;
    this.pendingSince = Date.now();
    this.pendingTimer = setTimeout(() => this.setPending(null), IDLE_LOCK_MS);
  }

  private lockIdle(): void {
    if (this.current.kind === 'unlocked') this.set({ kind: 'locked', methods: this.current.methods, idle: true });
  }

  onChange(listener: (state: AccountState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(state: AccountState): void {
    this.current = state;
    if (state.kind !== 'unlocked') {
      this.key = null;
      clearTimeout(this.idleTimer);
    }
    if (state.kind === 'signed-out') this.limits = null;
    for (const listener of this.listeners) listener(state);
  }

  /** Signs in and reads the account's state; false when sign-in was cancelled or failed. */
  async signInAndLoad(): Promise<boolean> {
    if (!(await this.signIn.signIn())) return false;
    this.setPending(null); // Possibly another person than the one who started a set-up or replacement.
    this.limits = null; // Possibly another user than before.
    await this.refresh();
    return true;
  }

  async signOut(): Promise<void> {
    this.setPending(null);
    // Lock locally even if the provider is slow, offline, or rejects sign-out.
    this.set({ kind: 'signed-out' });
    try {
      await this.signIn.signOut();
    } finally {
      // An operation already in flight can have restored a key while sign-out waited.
      this.setPending(null);
      this.set({ kind: 'signed-out' });
    }
  }

  /**
   * The short-link expiries this user's plan allows (#435), or null when not signed in or the
   * plan could not be read. Read from the API once per sign-in, and only when asked.
   */
  async shortLinkExpiries(): Promise<ShortExpiry[] | null> {
    if (!this.signIn.signedIn()) return null;
    const limits = (this.limits ??= this.client.plan().then((plan) => plan.shortLinkExpiries));
    try {
      return await limits;
    } catch {
      if (this.limits === limits) this.limits = null; // Try again next time.
      return null;
    }
  }

  /** A session token for one request beyond the free limits, or null when not signed in. */
  async sessionToken(): Promise<string | null> {
    return this.signIn.signedIn() ? this.signIn.token() : null;
  }

  /** Re-reads which unlock methods exist. Keeps the key unlocked if the account still uses it. */
  async refresh(guard?: () => boolean): Promise<void> {
    // A guarded unlock's refresh belongs only to that exact installed stamp.
    // A late response, including 401/403 or a different/empty key list, must
    // never mutate the state of a newer independently unlocked session.
    const current = () => { if (guard && !guard()) throw new AccountLockedError(); };
    current();
    this.checkIdle();
    current();
    if (!this.signIn.signedIn()) return this.expired();
    let keys;
    try {
      keys = guard ? await this.client.keys(guard) : await this.client.keys();
    } catch (error) {
      current();
      if (error instanceof AccountError && error.status === 403 && error.code === 'not_invited') return this.set({ kind: 'not-invited' });
      if (error instanceof AccountError && error.status === 401) return this.expired();
      throw error;
    }
    current();
    const methods = keys.map((key) => key.method);
    if (keys.length === 0) return this.set({ kind: 'needs-setup' });
    // An earlier set-up from this page landed although its answer was lost.
    if (!guard && this.pending && keys.every((key) => key.keyId === this.pending!.keyId)) {
      this.keep({ masterKey: this.pending.masterKey, keyId: this.pending.keyId });
      this.setPending(null);
      this.current = { kind: 'unlocked', methods };
    }
    // A key replacement from this page landed although its answer was lost (#447).
    if (!guard && this.rotation && this.key?.keyId === this.rotation.fromKeyId && keys.every((key) => key.keyId === this.rotation!.keyId)) {
      this.keep({ masterKey: this.rotation.masterKey, keyId: this.rotation.keyId });
      this.setPending(null);
    }
    // Otherwise a key another device replaced locks this page: the old key opens nothing now.
    const stillOurs = this.key !== null && keys.every((key) => key.keyId === this.key!.keyId);
    this.set({ kind: stillOurs ? 'unlocked' : 'locked', methods });
  }

  /** Forgets an unfinished set-up too: the next person to sign in on this page may be someone else. */
  private expired(): void {
    this.setPending(null);
    this.set({ kind: 'signed-out' });
  }

  /**
   * Makes the master key and recovery code; nothing is stored until `finishSetUp`. After a
   * failed attempt it returns the same ones for an hour, since that attempt may have stored them.
   * If it did and the hour is over, `finishSetUp` with new ones throws AlreadySetUpError.
   */
  async startSetUp(): Promise<PendingSetUp> {
    this.checkIdle();
    const pending = this.pending ?? (await prepareSetUp());
    this.setPending(pending);
    return pending;
  }

  /** Stores the prepared key once the person has saved the recovery code. Safe to retry. */
  async finishSetUp(pending: PendingSetUp): Promise<void> {
    this.setPending(pending); // This attempt may be the one that is stored, however long the dialog was open.
    try {
      this.keep(await commitSetUp(this.client, pending));
    } catch (error) {
      if (error instanceof AlreadySetUpError) this.setPending(null);
      throw error;
    }
    this.setPending(null);
    this.current = { kind: 'unlocked', methods: ['recovery-code'] };
    await this.refresh();
  }

  /** Throws WrongKeyError when the secret does not match. */
  async unlock(method: UnlockMethod, secret: string | Uint8Array, guard?: UnlockGuard): Promise<void> {
    await this.unlockWith(() => unlock(this.client, method, secret), guard);
  }

  /** Asks the passkey; throws PasskeyCancelledError, PasskeyUnsupportedError or WrongKeyError. */
  async unlockWithPasskey(guard?: UnlockGuard): Promise<void> {
    await this.unlockWith(() => unlockWithPasskey(this.client, this.passkeys), guard);
  }

  private async unlockWith(open: () => Promise<Unlocked>, guard?: UnlockGuard): Promise<void> {
    const known = this.current.kind === 'locked' ? this.current.methods : [];
    const allowed = () => !guard?.signal.aborted && (guard?.allowed?.() ?? true);
    if (!allowed()) throw new AccountLockedError();
    let installed: ReturnType<typeof unlockStamp>;
    const cancel = () => {
      // Do not capture a master key in an abort listener or lock a later,
      // independently installed unlock of the same account.
      if (installed && unlockStamp(this.key) === installed) this.lock();
    };
    guard?.signal.addEventListener('abort', cancel, { once: true });
    try {
      {
        const key = await open();
        if (!allowed()) throw new AccountLockedError();
        installed = unlockStamp(key);
        this.keep(key);
      }
      // Keep methods already known in case the refresh below fails.
      this.current = { kind: 'unlocked', methods: known };
      if (guard) await this.refresh(() => allowed() && !!installed && unlockStamp(this.key) === installed);
      else await this.refresh();
      if (!allowed()) { cancel(); throw new AccountLockedError(); }
    } finally {
      if (!allowed()) cancel();
      guard?.signal.removeEventListener('abort', cancel);
    }
  }

  /**
   * Adds a passkey, or replaces the account's passkey with a new one. The page's key cannot be
   * exported (#448), so `proof` (the recovery code or the current passkey) opens it again first;
   * WrongKeyError when it does not, and nothing changes.
   */
  async setPasskey(proof: UnlockProof): Promise<void> {
    await setPasskey(this.client, this.need(), this.passkeys, proof);
    await this.refresh();
  }

  lock(): void {
    if (this.current.kind === 'unlocked') this.set({ kind: 'locked', methods: this.current.methods });
  }

  private need(): Unlocked {
    const key = this.use();
    if (!key) throw new AccountLockedError();
    return key;
  }

  /**
   * A new recovery code and the master key it will open (#447); nothing is stored until
   * `finishRecoveryReplacement`. After a failed attempt it returns the same ones for an hour,
   * since that attempt may have stored them: show the same code again.
   */
  async startRecoveryReplacement(): Promise<PendingRotation> {
    const key = this.need();
    const rotation = this.rotation?.fromKeyId === key.keyId ? this.rotation : await prepareRotation(key);
    this.setPending(null, rotation);
    return rotation;
  }

  /**
   * Replaces the master key and recovery code once the person has saved the new code, which
   * revokes the old code, passkey and passphrase (#447); this page stays unlocked with the new key,
   * other pages lock. Safe to retry with the same `rotation`.
   */
  async finishRecoveryReplacement(rotation: PendingRotation): Promise<void> {
    const key = this.need();
    this.setPending(null, rotation);
    let replaced;
    try {
      replaced = await commitRotation(this.client, key, rotation);
    } catch (error) {
      // A different winner means this attempt cannot be retried. Do not
      // discard a newer session's state or an attempt whose answer was lost.
      if (error instanceof ConflictError && error.keyId && error.keyId !== key.keyId && this.key === key && this.rotation === rotation) {
        this.setPending(null);
        const guard = () => this.key === key;
        try {
          await this.refresh(guard);
        } catch {
          // The conflict already proves this key is no longer current.
        }
        if (guard()) this.lock(); // Fail closed even if the refresh was stale or unavailable.
      }
      throw error;
    }
    // Not if the page locked or switched accounts meanwhile.
    if (this.key === key) this.keep(replaced);
    this.setPending(null);
    await this.refresh();
  }

  /** Replaces the master key with one that `code` opens; see finishRecoveryReplacement. */
  async replaceRecoveryCode(code: string): Promise<void> {
    await this.finishRecoveryReplacement(await prepareRotation(this.need(), code));
  }

  /**
   * The server named another master key than this page's (a `wrong_key` answer): another device
   * replaced it. Reads the account again, which locks this page if so.
   */
  async keyChanged(): Promise<void> {
    try {
      await this.refresh();
    } catch {
      this.lock(); // Unknown: the page must not keep claiming to be unlocked with a revoked key.
    }
  }

  async removeMethod(method: UnlockMethod): Promise<void> {
    this.need(); // The request needs no key, but a page that locked itself changes nothing.
    await removeUnlockMethod(this.client, method);
    await this.refresh();
  }
}

/**
 * Checks the hour when the page wakes (#620): timers may have stopped while the device slept, and
 * the key must not stay, nor Settings say "Unlocked", until the rest of the timer runs out.
 */
export function checkIdleOnWake(account: Account, page: EventTarget = window, doc: EventTarget & { visibilityState: string } = document): void {
  const check = () => account.checkIdle();
  page.addEventListener('pageshow', check);
  page.addEventListener('focus', check);
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible') check();
  });
}

let pageAccount: Account | null | undefined;

/** This page's account, or null when accounts are not configured for this build. */
export function pageAccountOrNull(): Account | null {
  if (pageAccount === undefined) {
    const signIn = ACCOUNT_API ? createSignIn() : null;
    pageAccount = signIn ? new Account(signIn, ACCOUNT_API) : null;
    if (pageAccount) checkIdleOnWake(pageAccount);
  }
  return pageAccount;
}
