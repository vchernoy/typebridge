import { describe, expect, it, vi } from 'vitest';
import { accountTestServer, TEST_API, testToken } from '../../server/src/test-account-server';
import { AccountClient, AccountError, accountsAvailable, ConflictError } from './client';
import * as keyHelpers from './keys';
import { generateRecoveryCode, openMasterKeyCopy, unwrapDocumentKey, unwrapMasterKey, WrongKeyError, type UnlockMethod } from './keys';
import {
  accountState,
  AlreadySetUpError,
  commitSetUp,
  prepareSetUp,
  deleteStoredDocument,
  listDocuments,
  NoSuchMethodError,
  openStoredDocument,
  removeUnlockMethod,
  commitRotation,
  keyLineage,
  LiveSharePresentError,
  prepareRotation,
  saveDocument,
  setPasskey,
  setUpAccount,
  unlock,
  unlockWithPasskey,
  type Unlocked,
} from './session';

/**
 * Stores another wrapper of the account's key, opened with `proof`: a fixture for accounts with a
 * passphrase from before #660, or a recovery-code wrapper replaced in place. The app offers neither.
 */
async function storeWrapper(client: AccountClient, unlocked: Unlocked, proof: { method: UnlockMethod; secret: string | Uint8Array }, method: UnlockMethod, secret: string | Uint8Array): Promise<void> {
  const keys = await client.keys();
  const copy = await openMasterKeyCopy(keys.find((key) => key.method === proof.method)!.wrapped, proof.secret, unlocked.masterKey);
  try {
    await client.putKey(await copy.wrap(method, secret), unlocked.keyId, keys.find((key) => key.method === method)?.version ?? 0);
  } finally {
    copy.drop();
  }
}

// The client runs against the real Worker handler (SQLite + in-memory R2), not a mock.
const NOW = Date.UTC(2026, 11, 4, 12);

async function devices(env: Record<string, string> = {}) {
  const server = accountTestServer({ now: NOW, env });
  const client = async (user: string) => {
    const token = await testToken(user, NOW);
    return new AccountClient(`${TEST_API}/`, async () => token, server.fetch);
  };
  return { server, client };
}

describe('account client and session (#435)', () => {
  it('is off until an API is configured', () => {
    expect(accountsAvailable('')).toBe(false);
    expect(accountsAvailable('https://api.typebridge.net/api/v1')).toBe(true);
  });

  it('sets up an account once and unlocks it on another device with the recovery code', async () => {
    const { client } = await devices();
    const laptop = await client('user_a');
    expect(await laptop.me()).toBe('user_a');
    expect(await accountState(laptop)).toEqual({ setUp: false, methods: [] });
    const created = await setUpAccount(laptop);
    expect(created.recoveryCode).toMatch(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
    expect(await accountState(laptop)).toEqual({ setUp: true, methods: ['recovery-code'] });
    await expect(setUpAccount(laptop)).rejects.toBeInstanceOf(AlreadySetUpError);

    const phone = await client('user_a');
    await expect(unlock(phone, 'recovery-code', '0000-0000-0000-0000-0000-0000-0000-0000')).rejects.toBeInstanceOf(WrongKeyError);
    await expect(unlock(phone, 'passphrase', 'correct horse battery')).rejects.toBeInstanceOf(NoSuchMethodError);
    const unlocked = await unlock(phone, 'recovery-code', created.recoveryCode.toLowerCase());
    expect(unlocked.keyId).toBe(created.keyId);

    // What one device saves, the other opens.
    expect(await saveDocument(laptop, created, 'doc-1', 0, { title: 'Заметки', content: { text: 'privet', format: 'markdown' } })).toBe(1);
    expect(await openStoredDocument(phone, unlocked, 'doc-1')).toEqual({ revision: 1, title: 'Заметки', content: { text: 'privet', format: 'markdown' } });
  });

  it('keeps the set-up secrets when the answer to the write is lost, and retries safely', async () => {
    const { server } = await devices();
    const token = await testToken('user_a', NOW);
    let dropNextPut = true;
    // The server stores the key, but the browser never hears back.
    const flaky = new AccountClient(TEST_API, async () => token, async (input, init) => {
      const response = await server.fetch(input, init);
      if (init?.method === 'PUT' && dropNextPut) {
        dropNextPut = false;
        throw new TypeError('Failed to fetch');
      }
      return response;
    });
    const pending = await prepareSetUp();
    expect(await flaky.keys()).toEqual([]);
    await expect(commitSetUp(flaky, pending)).rejects.toBeInstanceOf(TypeError);
    // The same pending set-up finishes on retry, and its recovery code opens the account.
    expect((await commitSetUp(flaky, pending)).keyId).toBe(pending.keyId);
    expect((await unlock(flaky, 'recovery-code', pending.recoveryCode)).keyId).toBe(pending.keyId);
    // A different set-up still cannot take over the account.
    await expect(commitSetUp(flaky, await prepareSetUp())).rejects.toBeInstanceOf(AlreadySetUpError);
  });

  it('refuses document writes made with another account\'s key', async () => {
    const { server } = await devices();
    let signedIn = 'user_a';
    const tokens = { user_a: await testToken('user_a', NOW), user_b: await testToken('user_b', NOW) } as Record<string, string>;
    // One page's client: whoever is signed in now supplies the token.
    const switching = new AccountClient(TEST_API, async () => tokens[signedIn]!, server.fetch);
    const keyA = await setUpAccount(switching);
    signedIn = 'user_b';
    // B has no key yet: A's key cannot create documents there.
    await expect(saveDocument(switching, keyA, 'doc-1', 0, { title: 'A', content: 'from A' })).rejects.toMatchObject({ status: 409, code: 'wrong_key' });
    const keyB = await setUpAccount(switching);
    expect(await saveDocument(switching, keyB, 'doc-1', 0, { title: 'B', content: 'from B' })).toBe(1);
    // Neither a new document nor B's existing revision can be written or deleted with A's key.
    await expect(saveDocument(switching, keyA, 'doc-2', 0, { title: 'A', content: 'from A' })).rejects.toMatchObject({ status: 409, code: 'wrong_key' });
    await expect(saveDocument(switching, keyA, 'doc-1', 1, { title: 'A', content: 'from A' })).rejects.toMatchObject({ status: 409, code: 'wrong_key' });
    await expect(deleteStoredDocument(switching, keyA, 'doc-1', 1)).rejects.toMatchObject({ status: 409, code: 'wrong_key' });
    expect(await openStoredDocument(switching, keyB, 'doc-1')).toEqual({ revision: 1, title: 'B', content: 'from B' });
    expect((await listDocuments(switching, keyB)).docs.map((doc) => doc.id)).toEqual(['doc-1']);
    // Nor can an unlock method read from A be removed from B, though both are at version 1.
    signedIn = 'user_a';
    await storeWrapper(switching, keyA, { method: 'recovery-code', secret: keyA.recoveryCode }, 'passphrase', 'passphrase of account A');
    const aPassphrase = (await switching.keys()).find((key) => key.method === 'passphrase')!;
    signedIn = 'user_b';
    await storeWrapper(switching, keyB, { method: 'recovery-code', secret: keyB.recoveryCode }, 'passphrase', 'passphrase of account B');
    await expect(switching.deleteKey('passphrase', aPassphrase.version, aPassphrase.keyId)).rejects.toMatchObject({ status: 409, code: 'wrong_key' });
    expect((await accountState(switching)).methods.sort()).toEqual(['passphrase', 'recovery-code']);
  });

  it('lets only one of two devices set up the account', async () => {
    const { client } = await devices();
    const [a, b] = [await client('user_a'), await client('user_a')];
    const results = await Promise.allSettled([setUpAccount(a), setUpAccount(b)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(AlreadySetUpError);
  });

  it('stores, replaces and removes unlock method wrappers', async () => {
    const { client } = await devices();
    const device = await client('user_a');
    const created = await setUpAccount(device);
    const byCode = { method: 'recovery-code', secret: created.recoveryCode } as const;
    await storeWrapper(device, created, byCode, 'passphrase', 'correct horse battery staple');
    expect((await accountState(device)).methods.sort()).toEqual(['passphrase', 'recovery-code']);
    expect((await unlock(device, 'passphrase', 'correct horse battery staple')).keyId).toBe(created.keyId);

    // A new passphrase replaces the old one.
    // Another existing method can open the key for it too.
    await storeWrapper(device, created, { method: 'passphrase', secret: 'correct horse battery staple' }, 'passphrase', 'another long passphrase');
    await expect(unlock(device, 'passphrase', 'correct horse battery staple')).rejects.toBeInstanceOf(WrongKeyError);

    // A new recovery code wrapper replaces the old one on the server (the key stays: see #447 below).
    const code = generateRecoveryCode();
    await storeWrapper(device, created, byCode, 'recovery-code', code);
    await expect(unlock(device, 'recovery-code', created.recoveryCode)).rejects.toBeInstanceOf(WrongKeyError);
    expect((await unlock(device, 'recovery-code', code)).keyId).toBe(created.keyId);

    // A passkey's PRF output is a 32-byte secret.
    const prf = crypto.getRandomValues(new Uint8Array(32));
    await storeWrapper(device, created, { method: 'recovery-code', secret: code }, 'passkey-prf', prf);
    expect((await unlock(device, 'passkey-prf', prf)).keyId).toBe(created.keyId);

    await removeUnlockMethod(device, 'passphrase');
    await removeUnlockMethod(device, 'passkey-prf');
    await expect(removeUnlockMethod(device, 'recovery-code')).rejects.toMatchObject({ status: 409, code: 'last_key' });
    await expect(removeUnlockMethod(device, 'passphrase')).rejects.toBeInstanceOf(NoSuchMethodError);
  });

  it('replaces the master key so that old unlock methods and kept copies of their wrappers open nothing (#447)', async () => {
    const { server, client } = await devices();
    const device = await client('user_a');
    const created = await setUpAccount(device);
    await storeWrapper(device, created, { method: 'recovery-code', secret: created.recoveryCode }, 'passphrase', 'correct horse battery staple');
    await saveDocument(device, created, 'doc-1', 0, { title: 'One', content: 'first' });
    await saveDocument(device, created, 'doc-2', 0, { title: 'Two', content: 'second' });
    await saveDocument(device, created, 'doc-3', 0, { title: 'Three', content: 'gone' });
    await deleteStoredDocument(device, created, 'doc-3', 1);
    // What someone who read the wrappers before could have kept.
    const keptWrapper = (await device.keys()).find((key) => key.method === 'recovery-code')!.wrapped;

    // A save from another tab lands while the rotation is under way: it lists again.
    let raced = false;
    const racing = new AccountClient(`${TEST_API}/`, async () => testToken('user_a', NOW), async (input, init) => {
      if (!raced && init?.method === 'POST') {
        raced = true;
        await saveDocument(device, created, 'doc-2', 1, { title: 'Two', content: 'second, edited' });
      }
      return server.fetch(input, init);
    });
    const pending = await prepareRotation(created);
    expect(keyLineage(pending.keyId)).toBe(created.keyId);
    const replaced = await commitRotation(racing, created, pending);
    expect(raced).toBe(true);
    expect(replaced.keyId).toBe(pending.keyId);

    await expect(unlock(device, 'recovery-code', created.recoveryCode)).rejects.toBeInstanceOf(WrongKeyError);
    await expect(unlock(device, 'passphrase', 'correct horse battery staple')).rejects.toBeInstanceOf(NoSuchMethodError);
    expect((await accountState(device)).methods).toEqual(['recovery-code']);
    // The kept wrapper still opens the old master key, which opens no current document key.
    const oldKey = await unwrapMasterKey(keptWrapper, created.recoveryCode);
    for (const doc of (await device.list()).docs) await expect(unwrapDocumentKey(oldKey, doc.wrappedKey, doc.id)).rejects.toBeInstanceOf(WrongKeyError);

    const unlocked = await unlock(device, 'recovery-code', pending.recoveryCode);
    expect(unlocked.keyId).toBe(pending.keyId);
    expect(await openStoredDocument(device, unlocked, 'doc-2')).toEqual({ revision: 2, title: 'Two', content: 'second, edited' });
    expect((await listDocuments(device, unlocked)).docs.map((doc) => doc.title).sort()).toEqual(['One', 'Two']);
    // A page still holding the old key can no longer write.
    await expect(saveDocument(device, created, 'doc-1', 1, { title: 'One', content: 'stale' })).rejects.toMatchObject({ code: 'wrong_key' });
    expect(await saveDocument(device, unlocked, 'doc-1', 1, { title: 'One', content: 'new key' })).toBe(2);
    // A retry of a rotation whose answer was lost succeeds; one from the replaced key does not.
    expect((await commitRotation(device, created, pending)).keyId).toBe(pending.keyId);
    await expect(commitRotation(device, created, await prepareRotation(created))).rejects.toMatchObject({ code: 'conflict', keyId: pending.keyId });
  });

  it.each([false, true])('refuses an invalid prepared recovery wrapper before posting, even without documents (matching code: %s)', async (matchingCode) => {
    const { client } = await devices();
    const device = await client('user_a');
    const created = await setUpAccount(device);
    const pending = await prepareRotation(created);
    const other = await prepareRotation(created);
    const rotate = vi.spyOn(device, 'rotate');
    await expect(commitRotation(device, created, {
      ...pending, recovery: other.recovery,
      ...(matchingCode ? { recoveryCode: other.recoveryCode } : {}),
    })).rejects.toBeInstanceOf(WrongKeyError);
    expect(rotate).not.toHaveBeenCalled();
    expect((await unlock(device, 'recovery-code', created.recoveryCode)).keyId).toBe(created.keyId);
    expect((await device.list()).docs).toEqual([]);
  });

  it.each([false, true])('refuses an unusable replacement document wrapper before posting rotation (opens with another document key: %s)', async (wrongDocumentKey) => {
    const { client } = await devices();
    const device = await client('user_a');
    const created = await setUpAccount(device);
    await saveDocument(device, created, 'doc-1', 0, { title: 'One', content: 'first' });
    const pending = await prepareRotation(created);
    const unusableWrapper = wrongDocumentKey
      ? await keyHelpers.wrapDocumentKey(pending.masterKey, await keyHelpers.generateKey(), 'doc-1')
      : (await device.list()).docs[0]!.wrappedKey;
    const rotate = vi.spyOn(device, 'rotate');
    const rewrap = vi.spyOn(keyHelpers, 'rewrapDocumentKey').mockResolvedValueOnce(unusableWrapper);
    try {
      await expect(commitRotation(device, created, pending)).rejects.toBeInstanceOf(WrongKeyError);
      expect(rotate).not.toHaveBeenCalled();
    } finally {
      rewrap.mockRestore();
    }
    expect((await unlock(device, 'recovery-code', created.recoveryCode)).keyId).toBe(created.keyId);
    expect(await openStoredDocument(device, created, 'doc-1')).toEqual({ revision: 1, title: 'One', content: 'first' });
  });

  it.each(['wrapped_key', 'sealed_title'])('names the document that does not open, by when it was saved, and sends no rotation (damaged: %s)', async (column) => {
    const { server, client } = await devices();
    const device = await client('user_a');
    const created = await setUpAccount(device);
    await saveDocument(device, created, 'doc-1', 0, { title: 'One', content: 'first' });
    await saveDocument(device, created, 'doc-2', 0, { title: 'Two', content: 'second' });
    const savedAt = NOW - 5000;
    server.d1.db.prepare(`UPDATE account_docs SET updated_at = ?, ${column} = (SELECT ${column} FROM account_docs WHERE id = 'doc-1') WHERE id = 'doc-2'`).run(savedAt);
    const rotate = vi.spyOn(device, 'rotate');
    await expect(commitRotation(device, created, await prepareRotation(created))).rejects.toMatchObject({ name: 'UnreadableDocumentError', savedAt });
    expect(rotate).not.toHaveBeenCalled();
    expect((await unlock(device, 'recovery-code', created.recoveryCode)).keyId).toBe(created.keyId);
  });

  it('names no document when another device replaced the key just before the documents were listed', async () => {
    const { client } = await devices();
    const device = await client('user_a');
    const created = await setUpAccount(device);
    await saveDocument(device, created, 'doc-1', 0, { title: 'One', content: 'first' });
    const winner = await prepareRotation(created);
    const list = device.list.bind(device);
    vi.spyOn(device, 'list').mockImplementationOnce(async () => {
      await commitRotation(device, created, winner);
      return list();
    });
    await expect(commitRotation(device, created, await prepareRotation(created))).rejects.toMatchObject({ code: 'conflict', keyId: winner.keyId });
  });

  it('keeps the master key non-extractable after set-up, unlock and rotation (#448)', async () => {
    const { client } = await devices();
    const device = await client('user_a');
    const notExtractable = async ({ masterKey }: { masterKey: CryptoKey }) => {
      expect(masterKey.extractable).toBe(false);
      await expect(crypto.subtle.exportKey('raw', masterKey)).rejects.toBeTruthy();
    };
    const pending = await prepareSetUp();
    await notExtractable(pending);
    const created = await commitSetUp(device, pending);
    await notExtractable(created);
    const unlocked = await unlock(device, 'recovery-code', pending.recoveryCode);
    await notExtractable(unlocked);
    await saveDocument(device, unlocked, 'doc-1', 0, { title: 'One', content: 'first' });
    const rotation = await prepareRotation(unlocked);
    await notExtractable(rotation);
    const replaced = await commitRotation(device, unlocked, rotation);
    await notExtractable(replaced);
    // Documents still open, and save, with the non-extractable key.
    expect(await openStoredDocument(device, replaced, 'doc-1')).toEqual({ revision: 1, title: 'One', content: 'first' });
    expect(await saveDocument(device, replaced, 'doc-1', 1, { title: 'One', content: 'second' })).toBe(2);
  });

  it('does not replace the master key while the account has Live Share copies (#447)', async () => {
    const { server, client } = await devices();
    const device = await client('user_a');
    const created = await setUpAccount(device);
    const columns = (server.d1.db.prepare('PRAGMA table_info(live_share_versions)').all() as { name: string; notnull: number }[]).filter((c) => c.notnull);
    server.d1.db.prepare(`INSERT INTO live_share_versions (${columns.map((c) => c.name).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map((c) => (c.name === 'owner_id' ? 'user_a' : c.name.endsWith('_at') || ['revision', 'epoch', 'size'].includes(c.name) ? 1 : 'a'.repeat(32))));
    await expect(commitRotation(device, created, await prepareRotation(created))).rejects.toBeInstanceOf(LiveSharePresentError);
    expect((await unlock(device, 'recovery-code', created.recoveryCode)).keyId).toBe(created.keyId);
  });

  it('saves with revisions, reports conflicts, lists and deletes', async () => {
    const { client } = await devices({ ACCOUNT_QUOTA_BYTES: '4000' });
    const device = await client('user_a');
    const unlocked = await setUpAccount(device);
    expect(await saveDocument(device, unlocked, 'doc-1', 0, { title: 'One', content: 'first' })).toBe(1);
    expect(await saveDocument(device, unlocked, 'doc-1', 1, { title: 'One', content: 'second' })).toBe(2);
    expect(await saveDocument(device, unlocked, 'doc-2', 0, { title: 'Two', content: 'other' })).toBe(1);

    // A save from a stale revision is refused and names the current one.
    const stale = await saveDocument(device, unlocked, 'doc-1', 1, { title: 'One', content: 'lost?' }).catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(ConflictError);
    expect((stale as ConflictError).current).toBe(2);
    expect((await openStoredDocument(device, unlocked, 'doc-1'))?.content).toBe('second');

    const listed = await listDocuments(device, unlocked);
    expect(listed.docs.map((doc) => [doc.id, doc.revision, doc.title]).sort()).toEqual([
      ['doc-1', 2, 'One'],
      ['doc-2', 1, 'Two'],
    ]);
    expect(listed.quotaBytes).toBe(4000);
    expect(listed.usedBytes).toBeGreaterThan(0);

    await expect(deleteStoredDocument(device, unlocked, 'doc-1', 1)).rejects.toBeInstanceOf(ConflictError);
    await deleteStoredDocument(device, unlocked, 'doc-1', 2);
    expect(await openStoredDocument(device, unlocked, 'doc-1')).toBeNull();
    // Saving the id again as a new document continues after the deleted revision.
    expect(await saveDocument(device, unlocked, 'doc-1', 0, { title: 'One again', content: 'third' })).toBe(3);
    expect(await openStoredDocument(device, unlocked, 'doc-1')).toEqual({ revision: 3, title: 'One again', content: 'third' });

    // The quota is the server's to enforce.
    await expect(saveDocument(device, unlocked, 'big', 0, { title: 'Big', content: 'x'.repeat(5000) })).rejects.toMatchObject({ status: 413, code: 'quota_exceeded' });
  });

  it('cannot open documents with another account key, and needs sign-in', async () => {
    const { client, server } = await devices();
    const device = await client('user_a');
    const mine = await setUpAccount(device);
    await saveDocument(device, mine, 'doc-1', 0, { title: 'Mine', content: 'secret' });
    const other = await setUpAccount(await client('user_b'));
    await expect(openStoredDocument(device, other, 'doc-1')).rejects.toBeInstanceOf(WrongKeyError);

    // A server that swaps the title and content of one revision is caught.
    const swapping = new AccountClient(TEST_API, async () => testToken('user_a', NOW), async (input, init) => {
      const response = await server.fetch(input, init);
      const doc = (await response.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...doc, sealedTitle: doc.content, content: doc.sealedTitle }), { status: response.status });
    });
    await expect(openStoredDocument(swapping, mine, 'doc-1')).rejects.toBeInstanceOf(WrongKeyError);

    const signedOut = new AccountClient(TEST_API, async () => null, server.fetch);
    await expect(signedOut.keys()).rejects.toMatchObject({ status: 401, code: 'not_signed_in' });
    const stranger = await client('user_x');
    await expect(stranger.keys()).rejects.toBeInstanceOf(AccountError);
    await expect(stranger.keys()).rejects.toMatchObject({ status: 403, code: 'not_invited' });
  });
});

describe('passkey unlock (#435)', () => {
  /** A stand-in authenticator: each credential has its own PRF secret per salt. */
  function fakePasskeys() {
    const credentials = new Map<string, Uint8Array>();
    let next = 0;
    const prf = async (credential: string, salt: string) => {
      const seed = credentials.get(credential);
      if (!seed) throw new Error('unknown credential');
      return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${Array.from(seed).join(',')}|${salt}`)));
    };
    return {
      credentials,
      supported: () => true,
      async create() {
        const credential = `cred-${++next}`;
        credentials.set(credential, crypto.getRandomValues(new Uint8Array(32)));
        const prfSalt = `salt-${next}`;
        return { credential, prfSalt, secret: await prf(credential, prfSalt) };
      },
      secret: prf,
    };
  }

  it('adds a passkey, unlocks with it on another device, and replaces it', async () => {
    const { client } = await devices();
    const laptop = await client('user_a');
    const unlocked = await setUpAccount(laptop);
    const passkeys = fakePasskeys();
    await setPasskey(laptop, unlocked, passkeys, { method: 'recovery-code', secret: unlocked.recoveryCode });
    const stored = (await laptop.keys()).find((key) => key.method === 'passkey-prf')!;
    expect(stored.wrapped).toMatchObject({ credential: 'cred-1', prfSalt: 'salt-1' });

    const phone = await client('user_a');
    expect((await unlockWithPasskey(phone, passkeys)).keyId).toBe(unlocked.keyId);

    // Replacing makes the old passkey's secret useless. The current passkey can open the key for it.
    await setPasskey(laptop, unlocked, passkeys, { method: 'passkey-prf' });
    const oldSecret = await passkeys.secret('cred-1', 'salt-1');
    await expect(unlock(phone, 'passkey-prf', oldSecret)).rejects.toBeInstanceOf(WrongKeyError);
    expect((await unlockWithPasskey(phone, passkeys)).keyId).toBe(unlocked.keyId);

    await removeUnlockMethod(laptop, 'passkey-prf');
    await expect(unlockWithPasskey(phone, passkeys)).rejects.toBeInstanceOf(NoSuchMethodError);
  });

  it('adds a passkey only with a secret that opens this session\'s key (#448)', async () => {
    const { client } = await devices();
    const laptop = await client('user_a');
    const unlocked = await setUpAccount(laptop);
    const passkeys = fakePasskeys();
    const create = passkeys.create.bind(passkeys);
    let created = 0;
    passkeys.create = () => (created++, create());
    const before = JSON.stringify(await laptop.keys());

    await expect(setPasskey(laptop, unlocked, passkeys, { method: 'recovery-code', secret: generateRecoveryCode() })).rejects.toBeInstanceOf(WrongKeyError);
    await expect(setPasskey(laptop, unlocked, passkeys, { method: 'recovery-code', secret: 'not a code' })).rejects.toBeInstanceOf(WrongKeyError);
    // No passkey yet, so it cannot vouch for itself.
    await expect(setPasskey(laptop, unlocked, passkeys, { method: 'passkey-prf' })).rejects.toBeInstanceOf(NoSuchMethodError);
    // A page holding another key (another device replaced it) adds nothing, even with the right code.
    const stale = { ...unlocked, masterKey: (await prepareSetUp()).masterKey };
    await expect(setPasskey(laptop, stale, passkeys, { method: 'recovery-code', secret: unlocked.recoveryCode })).rejects.toBeInstanceOf(WrongKeyError);
    await expect(setPasskey(laptop, { ...unlocked, keyId: 'mk_other' }, passkeys, { method: 'recovery-code', secret: unlocked.recoveryCode })).rejects.toBeInstanceOf(ConflictError);
    expect(JSON.stringify(await laptop.keys())).toBe(before);
    expect(created).toBe(0); // Refused before a passkey is made.

    await setPasskey(laptop, unlocked, passkeys, { method: 'recovery-code', secret: unlocked.recoveryCode });
    expect((await accountState(laptop)).methods.sort()).toEqual(['passkey-prf', 'recovery-code']);
    expect((await unlockWithPasskey(await client('user_a'), passkeys)).keyId).toBe(unlocked.keyId);
    const withPasskey = JSON.stringify(await laptop.keys());
    // A passkey that does not open the stored wrapper changes nothing either.
    const wrongPasskey = { ...passkeys, secret: async () => crypto.getRandomValues(new Uint8Array(32)) };
    await expect(setPasskey(laptop, unlocked, wrongPasskey, { method: 'passkey-prf' })).rejects.toBeInstanceOf(WrongKeyError);
    expect(JSON.stringify(await laptop.keys())).toBe(withPasskey);
    // A passphrase set before #660 can vouch too; it is only checked, never made.
    await storeWrapper(laptop, unlocked, { method: 'recovery-code', secret: unlocked.recoveryCode }, 'passphrase', 'correct horse battery staple');
    await expect(setPasskey(laptop, unlocked, passkeys, { method: 'passphrase', secret: 'correct horse battery stapler' })).rejects.toBeInstanceOf(WrongKeyError);
    await setPasskey(laptop, unlocked, passkeys, { method: 'passphrase', secret: 'correct horse battery staple' });
    expect((await laptop.keys()).find((key) => key.method === 'passkey-prf')!.wrapped.credential).toBe(`cred-${created}`);
  });
});
