/**
 * The page's account (#435): who is signed in, whether the account's encryption is set up, and
 * the unlocked master key while this page is open. The UI reads `state` and calls the actions;
 * every action that talks to the server starts from something the person did. The master key
 * is kept in memory only: closing or reloading the page locks the account again.
 */
import { ACCOUNT_API, AccountClient, AccountError } from './client';
import { createSignIn, type SignInProvider } from './sign-in';
import { browserPasskeys, type PasskeyProvider } from './passkey';
import type { UnlockMethod } from './keys';
import type { ShortExpiry } from '../editor/short-link';
import {
  AlreadySetUpError,
  commitSetUp,
  prepareSetUp,
  removeUnlockMethod,
  replaceRecoveryCode,
  setPasskey,
  setUnlockMethod,
  unlock,
  unlockWithPasskey,
  type PendingSetUp,
  type Unlocked,
} from './session';

export type AccountState =
  | { kind: 'signed-out' }
  /** Signed in, but this user is not on the invite list. */
  | { kind: 'not-invited' }
  /** Signed in; encryption is not set up yet. */
  | { kind: 'needs-setup' }
  | { kind: 'locked'; methods: UnlockMethod[] }
  | { kind: 'unlocked'; methods: UnlockMethod[] };

export class Account {
  readonly client: AccountClient;
  private current: AccountState = { kind: 'signed-out' };
  private key: Unlocked | null = null;
  /** A set-up whose write has not succeeded yet; kept so a retry uses the same key and code. */
  private pending: PendingSetUp | null = null;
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

  /** The master key while unlocked on this page. */
  get unlocked(): Unlocked | null {
    return this.key;
  }

  onChange(listener: (state: AccountState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(state: AccountState): void {
    this.current = state;
    if (state.kind !== 'unlocked') this.key = null;
    if (state.kind === 'signed-out') this.limits = null;
    for (const listener of this.listeners) listener(state);
  }

  /** Signs in and reads the account's state; false when sign-in was cancelled or failed. */
  async signInAndLoad(): Promise<boolean> {
    if (!(await this.signIn.signIn())) return false;
    this.limits = null; // Possibly another user than before.
    await this.refresh();
    return true;
  }

  async signOut(): Promise<void> {
    this.pending = null;
    // Lock locally even if the provider is slow, offline, or rejects sign-out.
    this.set({ kind: 'signed-out' });
    try {
      await this.signIn.signOut();
    } finally {
      // An operation already in flight can have restored a key while sign-out waited.
      this.pending = null;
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
  async refresh(): Promise<void> {
    if (!this.signIn.signedIn()) return this.set({ kind: 'signed-out' });
    let keys;
    try {
      keys = await this.client.keys();
    } catch (error) {
      if (error instanceof AccountError && error.status === 403 && error.code === 'not_invited') return this.set({ kind: 'not-invited' });
      if (error instanceof AccountError && error.status === 401) return this.set({ kind: 'signed-out' });
      throw error;
    }
    const methods = keys.map((key) => key.method);
    if (keys.length === 0) return this.set({ kind: 'needs-setup' });
    // An earlier set-up from this page landed although its answer was lost.
    if (this.pending && keys.every((key) => key.keyId === this.pending!.keyId)) {
      this.key = { masterKey: this.pending.masterKey, keyId: this.pending.keyId };
      this.pending = null;
      this.current = { kind: 'unlocked', methods };
    }
    const stillOurs = this.key !== null && keys.every((key) => key.keyId === this.key!.keyId);
    this.set({ kind: stillOurs ? 'unlocked' : 'locked', methods });
  }

  /**
   * Makes the master key and recovery code; nothing is stored until `finishSetUp`. After a
   * failed attempt it returns the same ones, since that attempt may have stored them.
   */
  async startSetUp(): Promise<PendingSetUp> {
    this.pending ??= await prepareSetUp();
    return this.pending;
  }

  /** Stores the prepared key once the person has saved the recovery code. Safe to retry. */
  async finishSetUp(pending: PendingSetUp): Promise<void> {
    try {
      this.key = await commitSetUp(this.client, pending);
    } catch (error) {
      if (error instanceof AlreadySetUpError) this.pending = null;
      throw error;
    }
    this.pending = null;
    this.current = { kind: 'unlocked', methods: ['recovery-code'] };
    await this.refresh();
  }

  /** Throws WrongKeyError when the secret does not match. */
  async unlock(method: UnlockMethod, secret: string | Uint8Array): Promise<void> {
    await this.unlockWith(() => unlock(this.client, method, secret));
  }

  /** Asks the passkey; throws PasskeyCancelledError, PasskeyUnsupportedError or WrongKeyError. */
  async unlockWithPasskey(): Promise<void> {
    await this.unlockWith(() => unlockWithPasskey(this.client, this.passkeys));
  }

  private async unlockWith(open: () => Promise<Unlocked>): Promise<void> {
    const known = this.current.kind === 'locked' ? this.current.methods : [];
    this.key = await open();
    // Keep the methods already known in case the refresh below fails.
    this.current = { kind: 'unlocked', methods: known };
    await this.refresh();
  }

  /** Adds a passkey, or replaces the account's passkey with a new one. */
  async setPasskey(): Promise<void> {
    await setPasskey(this.client, this.need(), this.passkeys);
    await this.refresh();
  }

  lock(): void {
    if (this.current.kind === 'unlocked') this.set({ kind: 'locked', methods: this.current.methods });
  }

  private need(): Unlocked {
    if (!this.key) throw new Error('The account is locked');
    return this.key;
  }

  async setPassphrase(passphrase: string): Promise<void> {
    await setUnlockMethod(this.client, this.need(), 'passphrase', passphrase);
    await this.refresh();
  }

  /** Replaces the server's recovery wrapper; copies of the old wrapper are not revoked (#447). */
  async replaceRecoveryCode(code: string): Promise<void> {
    await replaceRecoveryCode(this.client, this.need(), code);
    await this.refresh();
  }

  async removeMethod(method: UnlockMethod): Promise<void> {
    await removeUnlockMethod(this.client, method);
    await this.refresh();
  }
}

let pageAccount: Account | null | undefined;

/** This page's account, or null when accounts are not configured for this build. */
export function pageAccountOrNull(): Account | null {
  if (pageAccount === undefined) {
    const signIn = ACCOUNT_API ? createSignIn() : null;
    pageAccount = signIn ? new Account(signIn, ACCOUNT_API) : null;
  }
  return pageAccount;
}
