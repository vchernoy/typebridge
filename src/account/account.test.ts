import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountTestServer, TEST_API, testToken } from '../../server/src/test-account-server';
import { Account, AccountLockedError, checkIdleOnWake, IDLE_LOCK_MS } from './account';
import { accountDocuments } from './documents';
import { generateRecoveryCode, openMasterKeyCopy, WrongKeyError } from './keys';
import { AlreadySetUpError } from './session';
import { createSignIn, type SignInProvider } from './sign-in';
import { createShortLink } from '../editor/short-link';
import { encodeSharePayload } from '../editor/share-link';

const NOW = Date.UTC(2026, 11, 4, 12);

function signInAs(user: string): SignInProvider {
  let token: string | null = null;
  return {
    token: async () => token,
    signedIn: () => token !== null,
    signIn: async () => ((token = await testToken(user, NOW)), true),
    signOut: async () => void (token = null),
  };
}

/** The page's master key cannot be exported (#448). */
async function expectNotExtractable(account: Account): Promise<void> {
  const key = account.unlocked!.masterKey;
  expect(key.extractable).toBe(false);
  await expect(crypto.subtle.exportKey('raw', key)).rejects.toBeTruthy();
}

/** A passphrase as earlier versions of the app could set it; the app no longer offers one (#448). */
async function addOldPassphrase(account: Account, passphrase: string, recoveryCode: string): Promise<void> {
  const keys = await account.client.keys();
  const copy = await openMasterKeyCopy(keys.find((key) => key.method === 'recovery-code')!.wrapped, recoveryCode, account.unlocked!.masterKey);
  try {
    await account.client.putKey(await copy.wrap('passphrase', passphrase), account.unlocked!.keyId, 0);
  } finally {
    copy.drop();
  }
  await account.refresh();
}

describe('page account (#435)', () => {
  it('reads the plan\'s short-link expiries once per sign-in and makes owner links with the session', async () => {
    const server = accountTestServer({ now: NOW, env: { ACCOUNT_UNLIMITED_USERS: 'user_owner' } });
    let reads = 0;
    const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (new Request(input, init).url.endsWith('/me')) reads++;
      return server.fetch(input, init);
    }) as typeof fetch;
    const encoded = await encodeSharePayload({ title: 'T', text: 'privet', format: 'plain', view: 'source', edit: true }, { compact: true });
    if (!encoded.ok) throw new Error('encode failed');
    const link = (expires: 'never' | number, sessionToken?: string | null) =>
      createShortLink({ payload: encoded.payload, base: 'https://typebridge.net/', expires, sessionToken: sessionToken ?? undefined, api: TEST_API }, fetchImpl);

    const owner = new Account(signInAs('user_owner'), TEST_API, fetchImpl);
    expect(await owner.shortLinkExpiries()).toBeNull();
    expect(await owner.sessionToken()).toBeNull();
    expect(reads).toBe(0); // Nothing is asked before sign-in.
    await owner.signInAndLoad();
    expect(await owner.shortLinkExpiries()).toEqual([1, 3, 7, 'never']);
    expect(await owner.shortLinkExpiries()).toEqual([1, 3, 7, 'never']);
    expect(reads).toBe(1);
    expect(await link('never', await owner.sessionToken())).toMatchObject({ ok: true, expiresAt: null });

    const free = new Account(signInAs('user_a'), TEST_API, fetchImpl);
    await free.signInAndLoad();
    expect(await free.shortLinkExpiries()).toEqual([1, 3, 7]);
    expect(await link('never', await free.sessionToken())).toEqual({ ok: false, reason: 'expiry' });

    await owner.signOut();
    expect(await owner.shortLinkExpiries()).toBeNull();
    // A session that ended is reported as such, not as a bad owner key.
    expect(await link('never', await testToken('user_owner', NOW - 120_000))).toEqual({ ok: false, reason: 'signed-out' });
  });

  it.each([false, true])('clears a key restored during sign-out (provider rejects: %s)', async (rejects) => {
    const server = accountTestServer({ now: NOW });
    const provider = signInAs('user_a');
    let finishSignOut!: () => void;
    const failure = new Error('provider unavailable');
    provider.signOut = () => new Promise<void>((resolve, reject) => {
      finishSignOut = () => rejects ? reject(failure) : resolve();
    });
    const account = new Account(provider, TEST_API, server.fetch);
    await account.signInAndLoad();
    const setup = await account.startSetUp();
    await account.finishSetUp(setup);
    account.lock();

    // Unlock has requested keys before sign-out, but its response arrives during sign-out.
    const readKeys = account.client.keys.bind(account.client);
    const keys = await readKeys();
    let releaseKeys!: () => void;
    account.client.keys = () => new Promise((resolve) => { releaseKeys = () => resolve(keys); });
    const unlocking = account.unlock('recovery-code', setup.recoveryCode);
    const signingOut = account.signOut();
    expect(account.unlocked).toBeNull();
    account.client.keys = readKeys;
    releaseKeys();
    await unlocking;
    expect(account.unlocked).not.toBeNull();
    const pending = await account.startSetUp();

    const result = rejects ? expect(signingOut).rejects.toBe(failure) : expect(signingOut).resolves.toBeUndefined();
    finishSignOut();
    await result;
    expect(account.state.kind).toBe('signed-out');
    expect(account.unlocked).toBeNull();
    expect(await account.startSetUp()).not.toBe(pending);
  });

  it('forgets encryption keys before a pending sign-out that fails (#448)', async () => {
    const server = accountTestServer({ now: NOW });
    const provider = signInAs('user_a');
    let rejectSignOut!: (error: Error) => void;
    provider.signOut = () =>
      new Promise<void>((_resolve, reject) => {
        rejectSignOut = reject;
      });
    const account = new Account(provider, TEST_API, server.fetch);
    await account.signInAndLoad();
    await account.finishSetUp(await account.startSetUp());
    expect(account.unlocked).not.toBeNull();
    // A not-yet-committed setup must also be forgotten, not reused after failed sign-out.
    const pending = await account.startSetUp();
    const seen: string[] = [];
    account.onChange((state) => seen.push(state.kind));

    const signingOut = account.signOut();
    expect(account.unlocked).toBeNull();
    expect(account.state.kind).toBe('signed-out');
    expect(seen).toEqual(['signed-out']);
    const failure = new Error('provider unavailable');
    const rejected = expect(signingOut).rejects.toBe(failure);
    rejectSignOut(failure);
    await rejected;
    expect(account.unlocked).toBeNull();
    expect(account.state.kind).toBe('signed-out');
    expect(await account.startSetUp()).not.toBe(pending);
    // The provider may still be signed in; refreshing must require an explicit unlock.
    await account.refresh();
    expect(account.state).toEqual({ kind: 'locked', methods: ['recovery-code'] });
    expect(account.unlocked).toBeNull();
  });

  it('walks from sign-in through set-up, lock and unlock', async () => {
    const server = accountTestServer({ now: NOW });
    const account = new Account(signInAs('user_a'), TEST_API, server.fetch);
    const seen: string[] = [];
    account.onChange((state) => seen.push(state.kind));
    expect(account.state.kind).toBe('signed-out');
    expect(await account.signInAndLoad()).toBe(true);
    expect(account.state.kind).toBe('needs-setup');

    // Nothing is stored until the person confirms they saved the code.
    const pending = await account.startSetUp();
    expect(await account.client.keys()).toEqual([]);
    await account.finishSetUp(pending);
    expect(account.state).toEqual({ kind: 'unlocked', methods: ['recovery-code'] });
    expect(account.unlocked?.keyId).toBe(pending.keyId);
    await expectNotExtractable(account);

    await addOldPassphrase(account, 'correct horse battery staple', pending.recoveryCode);
    expect(account.state.kind === 'unlocked' && account.state.methods.sort()).toEqual(['passphrase', 'recovery-code']);
    account.lock();
    expect(account.state.kind).toBe('locked');
    expect(account.unlocked).toBeNull();
    await expect(account.unlock('passphrase', 'not the passphrase')).rejects.toBeInstanceOf(WrongKeyError);
    expect(account.state.kind).toBe('locked');
    // If the refresh after unlocking fails, the methods known before are kept.
    const methodsBefore = account.state.kind === 'locked' ? account.state.methods : [];
    const keysCall = account.client.keys.bind(account.client);
    let calls = 0;
    account.client.keys = async () => (++calls === 2 ? Promise.reject(new TypeError('Failed to fetch')) : keysCall());
    await expect(account.unlock('passphrase', 'correct horse battery staple')).rejects.toBeInstanceOf(TypeError);
    expect(account.state).toEqual({ kind: 'unlocked', methods: methodsBefore });
    account.client.keys = keysCall;
    account.lock();
    await account.unlock('passphrase', 'correct horse battery staple');
    expect(account.unlocked?.keyId).toBe(pending.keyId);
    await expectNotExtractable(account);

    // A new recovery code replaces the master key, which removes the passphrase wrapping the old one (#447).
    await account.replaceRecoveryCode('0000-0000-0000-0000-0000-0000-0000-0000');
    expect(account.state).toEqual({ kind: 'unlocked', methods: ['recovery-code'] });
    expect(account.unlocked?.keyId).not.toBe(pending.keyId);
    await expectNotExtractable(account);
    await account.signOut();
    expect(account.state.kind).toBe('signed-out');
    expect(account.unlocked).toBeNull();
    expect(seen).toContain('needs-setup');

    // Another device signs in to a set-up, locked account and unlocks with the new code.
    const other = new Account(signInAs('user_a'), TEST_API, server.fetch);
    await other.signInAndLoad();
    expect(other.state).toEqual({ kind: 'locked', methods: ['recovery-code'] });
    await other.unlock('recovery-code', '0000-0000-0000-0000-0000-0000-0000-0000');
    expect(other.state.kind).toBe('unlocked');
  });

  it('asks for the recovery code to add a passkey, and a wrong one changes nothing (#448)', async () => {
    const server = accountTestServer({ now: NOW });
    const prf = crypto.getRandomValues(new Uint8Array(32));
    let made = 0;
    const passkeys = {
      supported: () => true,
      create: async () => (made++, { credential: 'cred-1', prfSalt: 'salt-1', secret: prf }),
      secret: async () => prf,
    };
    const account = new Account(signInAs('user_a'), TEST_API, server.fetch, passkeys);
    await account.signInAndLoad();
    const pending = await account.startSetUp();
    await account.finishSetUp(pending);
    const before = JSON.stringify(await account.client.keys());
    await expect(account.setPasskey({ method: 'recovery-code', secret: generateRecoveryCode() })).rejects.toBeInstanceOf(WrongKeyError);
    expect(JSON.stringify(await account.client.keys())).toBe(before);
    expect(made).toBe(0);
    expect(account.state).toEqual({ kind: 'unlocked', methods: ['recovery-code'] });

    await account.setPasskey({ method: 'recovery-code', secret: pending.recoveryCode });
    expect(account.state.kind === 'unlocked' && account.state.methods.sort()).toEqual(['passkey-prf', 'recovery-code']);
    await expectNotExtractable(account);
    // Replacing it can use the current passkey instead of the code.
    await account.setPasskey({ method: 'passkey-prf' });
    account.lock();
    await account.unlockWithPasskey();
    expect(account.unlocked?.keyId).toBe(pending.keyId);
    await expectNotExtractable(account);
  });

  it('retries a set-up whose answer was lost with the same code', async () => {
    const server = accountTestServer({ now: NOW });
    let drop = true;
    const account = new Account(signInAs('user_a'), TEST_API, async (input, init) => {
      const response = await server.fetch(input, init);
      if (init?.method === 'PUT' && drop) {
        drop = false;
        throw new TypeError('Failed to fetch');
      }
      return response;
    });
    await account.signInAndLoad();
    const pending = await account.startSetUp();
    await expect(account.finishSetUp(pending)).rejects.toBeInstanceOf(TypeError);
    // Asking again gives the same code, and finishing again succeeds.
    expect((await account.startSetUp()).recoveryCode).toBe(pending.recoveryCode);
    await account.finishSetUp(pending);
    expect(account.state).toEqual({ kind: 'unlocked', methods: ['recovery-code'] });
    expect(account.unlocked?.keyId).toBe(pending.keyId);

    // A refresh after a lost answer also recognises this page's set-up.
    const other = new Account(signInAs('user_b'), TEST_API, async (input, init) => {
      const response = await server.fetch(input, init);
      if (init?.method === 'PUT') throw new TypeError('Failed to fetch');
      return response;
    });
    await other.signInAndLoad();
    await expect(other.finishSetUp(await other.startSetUp())).rejects.toBeInstanceOf(TypeError);
    await other.refresh();
    expect(other.state.kind).toBe('unlocked');
  });

  it('refuses a second set-up and reports uninvited users', async () => {
    const server = accountTestServer({ now: NOW });
    const first = new Account(signInAs('user_a'), TEST_API, server.fetch);
    const second = new Account(signInAs('user_a'), TEST_API, server.fetch);
    await first.signInAndLoad();
    await second.signInAndLoad();
    const late = await second.startSetUp();
    await first.finishSetUp(await first.startSetUp());
    await expect(second.finishSetUp(late)).rejects.toBeInstanceOf(AlreadySetUpError);

    const stranger = new Account(signInAs('user_x'), TEST_API, server.fetch);
    await stranger.signInAndLoad();
    expect(stranger.state.kind).toBe('not-invited');
  });

  it('has no sign-in provider unless one is configured', async () => {
    expect(createSignIn('')).toBeNull();
    expect(createSignIn('clerk:pk_unknown')).toBeNull();
    const provider = createSignIn('test:https://signin.test/token', async () => new Response(JSON.stringify({ token: 't1' })))!;
    expect(provider.signedIn()).toBe(false);
    expect(await provider.signIn()).toBe(true);
    expect(await provider.token()).toBe('t1');
    await provider.signOut();
    expect(await provider.token()).toBeNull();
    const failing = createSignIn('test:https://signin.test/token', async () => new Response('', { status: 500 }))!;
    expect(await failing.signIn()).toBe(false);
  });
});

describe('locking after an hour without account use (#448)', () => {
  beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());
  const content = { title: 'T', text: 'text', format: 'plain' as const };

  async function unlockedAccount(fetchImpl?: (server: typeof fetch) => typeof fetch) {
    const server = accountTestServer({ now: NOW });
    const account = new Account(signInAs('user_a'), TEST_API, fetchImpl?.(server.fetch) ?? server.fetch);
    await account.signInAndLoad();
    const { recoveryCode } = await account.startSetUp();
    await account.finishSetUp(await account.startSetUp());
    const items = new Map<string, string>();
    const docs = accountDocuments(account, { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) });
    return { account, docs, recoveryCode };
  }

  it('locks when the hour is over, says so once, and unlocking starts a new hour', async () => {
    const { account, docs, recoveryCode } = await unlockedAccount();
    const seen: unknown[] = [];
    account.onChange((state) => seen.push(state));
    vi.advanceTimersByTime(IDLE_LOCK_MS - 1);
    expect(account.state.kind).toBe('unlocked');
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([{ kind: 'locked', methods: ['recovery-code'], idle: true }]);
    expect(account.unlocked).toBeNull();
    expect(await docs.save('local-1', content)).toEqual({ ok: false, reason: 'locked' });
    await expect(account.replaceRecoveryCode(generateRecoveryCode())).rejects.toBeInstanceOf(AccountLockedError);
    await expect(account.removeMethod('recovery-code')).rejects.toBeInstanceOf(AccountLockedError);

    await account.unlock('recovery-code', recoveryCode);
    vi.advanceTimersByTime(IDLE_LOCK_MS - 1);
    expect(account.state).toEqual({ kind: 'unlocked', methods: ['recovery-code'] });
    expect(await docs.save('local-1', content)).toEqual({ ok: true, revision: 1 });
    vi.advanceTimersByTime(IDLE_LOCK_MS);
    expect(account.state.kind).toBe('locked');
  });

  it('starts the hour again on save, list, open and a changed unlock method, not on a look at the state', async () => {
    const { account, docs, recoveryCode } = await unlockedAccount();
    await addOldPassphrase(account, 'correct horse battery staple', recoveryCode);
    const uses = [
      () => docs.save('local-1', content),
      () => docs.list(),
      () => docs.open('local-1'),
      () => account.removeMethod('passphrase'),
      () => account.replaceRecoveryCode(generateRecoveryCode()),
    ];
    for (const use of uses) {
      vi.advanceTimersByTime(IDLE_LOCK_MS - 1);
      await use();
    }
    vi.advanceTimersByTime(IDLE_LOCK_MS - 1);
    expect(docs.ready()).toBe(true);
    expect(docs.linked('local-1')).toEqual({ accountId: 'local-1', revision: 1 });
    expect(account.unlocked).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(account.state.kind).toBe('locked');
  });

  it('locks at the first use after a sleep that held the timer back', async () => {
    const { account, docs } = await unlockedAccount();
    vi.setSystemTime(NOW + IDLE_LOCK_MS);
    expect(account.state.kind).toBe('unlocked'); // The timer has not fired.
    expect(docs.ready()).toBe(false);
    expect(await docs.save('local-1', content)).toEqual({ ok: false, reason: 'locked' });
    expect(account.state).toEqual({ kind: 'locked', methods: ['recovery-code'], idle: true });
  });

  it.each(['visibilitychange', 'pageshow', 'focus'])('locks on %s after a sleep that held the timer back, without any account action (#620)', async (type) => {
    const { account } = await unlockedAccount();
    const page = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
    checkIdleOnWake(account, page, doc);
    const wake = () => (type === 'visibilitychange' ? doc : page).dispatchEvent(new Event(type));
    const seen: unknown[] = [];
    account.onChange((state) => seen.push(state));
    vi.setSystemTime(NOW + IDLE_LOCK_MS - 1);
    doc.visibilityState = 'visible';
    wake();
    expect(account.state.kind).toBe('unlocked');

    vi.setSystemTime(NOW + 9 * IDLE_LOCK_MS);
    if (type === 'visibilitychange') {
      doc.visibilityState = 'hidden';
      wake();
      expect(account.state.kind).toBe('unlocked');
      doc.visibilityState = 'visible';
    }
    wake();
    wake();
    expect(seen).toEqual([{ kind: 'locked', methods: ['recovery-code'], idle: true }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  /** Signed in to an account whose set-up was stored, but the answer to it was lost. */
  async function unfinishedSetUp() {
    const server = accountTestServer({ now: NOW });
    let drop = true;
    const account = new Account(signInAs('user_a'), TEST_API, async (input, init) => {
      const response = await server.fetch(input, init);
      if (init?.method === 'PUT' && drop) throw new TypeError('Failed to fetch');
      return response;
    });
    await account.signInAndLoad();
    const pending = await account.startSetUp();
    await expect(account.finishSetUp(pending)).rejects.toBeInstanceOf(TypeError);
    drop = false;
    expect(vi.getTimerCount()).toBe(1); // Forgetting it does not wait for the next account use.
    return { account, pending };
  }

  it.each([
    ['the timer', () => void vi.advanceTimersByTime(IDLE_LOCK_MS)],
    ['the clock after a sleep', () => void vi.setSystemTime(NOW + 24 * IDLE_LOCK_MS)],
  ])('forgets an unfinished set-up an hour after the last attempt, by %s (#621)', async (_by, wait) => {
    const { account, pending } = await unfinishedSetUp();
    wait();
    const again = await account.startSetUp();
    expect(again.recoveryCode).not.toBe(pending.recoveryCode);
    expect(again.keyId).not.toBe(pending.keyId);
    await expect(account.finishSetUp(again)).rejects.toBeInstanceOf(AlreadySetUpError);
    expect(vi.getTimerCount()).toBe(0);
    await account.refresh();
    expect(account.state).toEqual({ kind: 'locked', methods: ['recovery-code'] });
    // The code saved at the first attempt is the one that opens the account.
    await account.unlock('recovery-code', pending.recoveryCode);
    expect(account.unlocked?.keyId).toBe(pending.keyId);
  });

  it('does not unlock by an unfinished set-up on a refresh after the hour', async () => {
    const { account } = await unfinishedSetUp();
    vi.setSystemTime(NOW + IDLE_LOCK_MS);
    await account.refresh();
    expect(account.state).toEqual({ kind: 'locked', methods: ['recovery-code'] });
  });

  it('forgets an unfinished set-up when the sign-in expires, so the next person gets another code (#628)', async () => {
    const server = accountTestServer({ now: NOW });
    let user = 'user_a';
    let expired = false;
    const provider = signInAs('user_a');
    provider.token = async () => (expired ? 'expired' : testToken(user, NOW));
    const account = new Account(provider, TEST_API, server.fetch);
    await account.signInAndLoad();
    const first = await account.startSetUp();
    expired = true;
    await account.refresh();
    expect(account.state.kind).toBe('signed-out');
    expect(vi.getTimerCount()).toBe(0);
    expired = false;
    user = 'user_b';
    await account.signInAndLoad();
    const second = await account.startSetUp();
    expect(second.recoveryCode).not.toBe(first.recoveryCode);
    expect(second.keyId).not.toBe(first.keyId);
  });

  it('counts the hour of an unfinished set-up from the last attempt', async () => {
    const { account, pending } = await unfinishedSetUp();
    vi.advanceTimersByTime(IDLE_LOCK_MS - 1);
    expect((await account.startSetUp()).recoveryCode).toBe(pending.recoveryCode);
    vi.advanceTimersByTime(IDLE_LOCK_MS - 1);
    await account.finishSetUp(await account.startSetUp());
    expect(account.unlocked?.keyId).toBe(pending.keyId);
  });

  it('finishes a set-up whose code was saved only after an hour, also when the answer is lost', async () => {
    const server = accountTestServer({ now: NOW });
    let drop = true;
    const account = new Account(signInAs('user_a'), TEST_API, async (input, init) => {
      const response = await server.fetch(input, init);
      if (init?.method === 'PUT' && drop) throw new TypeError('Failed to fetch');
      return response;
    });
    await account.signInAndLoad();
    const pending = await account.startSetUp(); // The dialog stays open.
    vi.advanceTimersByTime(IDLE_LOCK_MS);
    await expect(account.finishSetUp(pending)).rejects.toBeInstanceOf(TypeError);
    drop = false;
    await account.finishSetUp(await account.startSetUp());
    expect(account.unlocked?.keyId).toBe(pending.keyId);
  });

  it('lets a save that has started finish', async () => {
    let reached = () => {};
    let release = () => {};
    const started = new Promise<void>((resolve) => (reached = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    const { account, docs } = await unlockedAccount((server) => (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT' && String(input).includes('/account/docs/')) {
        reached();
        await held;
      }
      return server(input, init);
    }) as typeof fetch);
    const saving = docs.save('local-1', content);
    await started;
    vi.advanceTimersByTime(IDLE_LOCK_MS);
    expect(account.state.kind).toBe('locked');
    release();
    expect(await saving).toEqual({ ok: true, revision: 1 });
    expect(account.unlocked).toBeNull();
  });

  it('leaves no timer behind after a lock or sign-out', async () => {
    const { account, recoveryCode } = await unlockedAccount();
    expect(vi.getTimerCount()).toBe(1);
    account.lock();
    expect(vi.getTimerCount()).toBe(0);
    await account.unlock('recovery-code', recoveryCode);
    await account.signOut();
    expect(vi.getTimerCount()).toBe(0);
  });
});
