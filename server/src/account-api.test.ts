import { afterEach, describe, expect, it, vi } from 'vitest';
import { handle, parseConfig, type Limiter } from './api';
import { MemoryStore } from './store';
import { accountTestServer, TEST_API, TEST_ISSUER, TEST_JWKS, testToken } from './test-account-server';
import { MemoryR2, SqliteD1 } from './test-helpers';
import worker, { type Env } from './worker';
import { generateKey, openDocument, sealDocument, unwrapDocumentKey, wrapDocumentKey } from '../../src/account/keys';

const NOW = Date.UTC(2026, 11, 3, 12);

const sealed = (n = 1, ctLength = 40) => ({ v: 1, iv: 'A'.repeat(16), ct: String(n).repeat(ctLength) });
const docBody = (n = 1, ctLength = 40) => ({ wrappedKey: sealed(n), sealedTitle: sealed(n), content: sealed(n, ctLength) });

async function setup(env: Record<string, string> = {}, limiter?: Limiter) {
  const server = accountTestServer({ now: NOW, env: { ACCOUNT_QUOTA_BYTES: '600', ACCOUNT_UNLIMITED_USERS: 'user_owner', ...env }, limiter });
  const tokens = { a: await testToken('user_a', NOW), b: await testToken('user_b', NOW), owner: await testToken('user_owner', NOW), stranger: await testToken('user_x', NOW) };
  const users = { a: 'user_a', b: 'user_b', owner: 'user_owner', stranger: 'user_x' };
  const call = async (who: keyof typeof tokens | null, method: string, path: string, body?: unknown) => {
    // Document writes name the account's key; set one up for users who write documents.
    if (who && who !== 'stranger' && path.startsWith('docs/') && (method === 'PUT' || method === 'DELETE') && !/[?&]key=/.test(path)) {
      const userId = users[who];
      if ((await server.store.keys(userId)).length === 0) await server.store.putKey(userId, 'recovery-code', `mk_${who}`, '{}', 0, NOW);
      path += `${path.includes('?') ? '&' : '?'}key=mk_${who}`;
    }
    // Unlock-method deletes name the account's key too.
    if (who && who !== 'stranger' && path.startsWith('keys/') && method === 'DELETE' && !/[?&]key=/.test(path)) {
      const keyId = (await server.store.keys(users[who]))[0]?.key_id;
      if (keyId) path += `${path.includes('?') ? '&' : '?'}key=${keyId}`;
    }
    const response = await server.fetch(`${TEST_API}/account/${path}`, {
      method,
      headers: { ...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : undefined };
  };
  return { call, r2: server.r2, store: server.store, config: server.deps.account!.config, backUp: server.backUp, d1: server.d1 };
}

afterEach(() => vi.unstubAllGlobals());

describe('account API (#435)', () => {
  it('takes document writes only with the account\'s own key', async () => {
    const { call, store } = await setup();
    // No key set up yet: nothing can be written.
    expect((await call('a', 'PUT', 'docs/doc-1?base=0&key=mk_any', docBody(1))).body).toEqual({ error: 'wrong_key', keyId: null });
    await store.putKey('user_a', 'recovery-code', 'mk_a', '{}', 0, NOW);
    expect((await call('a', 'PUT', 'docs/doc-1?base=0&key=mk_b', docBody(1))).body).toEqual({ error: 'wrong_key', keyId: 'mk_a' });
    expect((await call('a', 'PUT', 'docs/doc-1?base=0&key=', docBody(1))).body).toEqual({ error: 'wrong_key', keyId: 'mk_a' });
    expect((await call('a', 'PUT', 'docs/doc-1?base=0&key=mk_a', docBody(1))).body).toEqual({ revision: 1 });
    expect((await call('a', 'DELETE', 'docs/doc-1?revision=1&key=mk_b')).body).toEqual({ error: 'wrong_key', keyId: 'mk_a' });
    expect((await call('a', 'GET', 'docs/doc-1')).body).toMatchObject({ revision: 1 });
  });

  it('needs an invited, signed-in user', async () => {
    const { call } = await setup();
    expect((await call(null, 'GET', 'docs')).status).toBe(401);
    expect((await call('stranger', 'GET', 'docs')).status).toBe(403);
    expect((await call('a', 'GET', 'docs')).body).toEqual({ docs: [], usedBytes: 0, quotaBytes: 600 });
  });

  it('stores wrapped master keys per unlock method and never removes the last one', async () => {
    const { call } = await setup();
    const keyId = 'mk_aaaaaaaaaaaaaaaa';
    const wrapped = { v: 1, method: 'recovery-code', salt: 'c2FsdA', iv: 'aXY', ct: 'Y3Q' };
    const passkey = { ...wrapped, method: 'passkey-prf' };
    expect((await call('a', 'PUT', 'keys/recovery-code?base=0', { keyId, wrapped })).body).toEqual({ version: 1 });
    expect((await call('a', 'PUT', 'keys/passkey-prf?base=0', { keyId, wrapped: passkey })).body).toEqual({ version: 1 });
    // The envelope must name the method it is stored under, and look like an envelope.
    expect((await call('a', 'PUT', 'keys/passphrase?base=0', { keyId, wrapped })).body).toEqual({ error: 'bad_key' });
    expect((await call('a', 'PUT', 'keys/passphrase?base=0', { keyId, wrapped: { method: 'passphrase', v: 1, iv: 'not base64!', ct: 'x' } })).status).toBe(400);
    expect((await call('a', 'PUT', 'keys/passphrase?base=0', { keyId: 'short', wrapped: { ...wrapped, method: 'passphrase' } })).status).toBe(400);
    expect((await call('a', 'PUT', 'keys/passphrase', { keyId, wrapped: { ...wrapped, method: 'passphrase' } })).body).toEqual({ error: 'bad_revision' });
    expect((await call('a', 'PUT', 'keys/other?base=0', { keyId, wrapped })).status).toBe(404);
    expect((await call('a', 'GET', 'keys')).body).toEqual({
      keys: [
        { method: 'passkey-prf', keyId, version: 1, wrapped: passkey },
        { method: 'recovery-code', keyId, version: 1, wrapped },
      ],
    });
    expect((await call('b', 'GET', 'keys')).body).toEqual({ keys: [] });
    // Replacing a wrapper is compare-and-set on its version.
    expect((await call('a', 'PUT', 'keys/recovery-code?base=1', { keyId, wrapped: { ...wrapped, ct: 'bmV3' } })).body).toEqual({ version: 2 });
    expect((await call('a', 'PUT', 'keys/recovery-code?base=1', { keyId, wrapped })).body).toEqual({ error: 'conflict', version: 2, keyId });
    expect((await call('a', 'DELETE', `keys/passkey-prf?version=1&key=mk_other`)).body).toEqual({ error: 'wrong_key', keyId });
    expect((await call('a', 'DELETE', 'keys/passkey-prf?version=2')).body).toEqual({ error: 'conflict', version: 1, keyId });
    expect((await call('a', 'DELETE', 'keys/passkey-prf')).status).toBe(400);
    expect((await call('a', 'DELETE', 'keys/passkey-prf?version=1')).status).toBe(204);
    expect((await call('a', 'DELETE', 'keys/recovery-code?version=2')).body).toEqual({ error: 'last_key' });
    expect((await call('a', 'DELETE', 'keys/passphrase?version=1')).status).toBe(404);
    // Added again, a removed method continues after its last version, so requests from before the
    // removal cannot restore the old wrapper or delete the new one.
    expect((await call('a', 'PUT', 'keys/passkey-prf?base=0', { keyId, wrapped: { ...passkey, ct: 'bmV3' } })).body).toEqual({ version: 2 });
    expect((await call('a', 'PUT', 'keys/passkey-prf?base=1', { keyId, wrapped: passkey })).body).toEqual({ error: 'conflict', version: 2, keyId });
    expect((await call('a', 'DELETE', 'keys/passkey-prf?version=1')).body).toEqual({ error: 'conflict', version: 2, keyId });
  });

  it('stores only the known fields of an envelope (#448)', async () => {
    const { call } = await setup();
    const keyId = 'mk_aaaaaaaaaaaaaaaa';
    const passphrase = { v: 1, method: 'passphrase', salt: 'c2FsdA', iterations: 600_000, iv: 'aXY', ct: 'Y3Q' };
    const passkey = { v: 1, method: 'passkey-prf', salt: 'c2FsdA', iv: 'aXY', ct: 'Y3Q', credential: 'Y3JlZA', prfSalt: 'cHJm' };
    expect((await call('a', 'PUT', 'keys/passphrase?base=0', { keyId, wrapped: { ...passphrase, note: 'extra', nested: { a: 1 } } })).status).toBe(200);
    expect((await call('a', 'PUT', 'keys/passkey-prf?base=0', { keyId, wrapped: { ...passkey, name: 'My phone' } })).status).toBe(200);
    expect((await call('a', 'GET', 'keys')).body).toEqual({
      keys: [
        { method: 'passkey-prf', keyId, version: 1, wrapped: passkey },
        { method: 'passphrase', keyId, version: 1, wrapped: passphrase },
      ],
    });
    // A known field of the wrong type is refused rather than dropped: without it nothing unlocks.
    for (const bad of [{ salt: { a: 1 } }, { salt: 'not base64!' }, { iterations: '600000' }, { iterations: 1.5 }]) {
      expect((await call('a', 'PUT', 'keys/passphrase?base=1', { keyId, wrapped: { ...passphrase, ...bad } })).body).toEqual({ error: 'bad_key' });
    }
    expect((await call('a', 'PUT', 'keys/passkey-prf?base=1', { keyId, wrapped: { ...passkey, credential: 7 } })).body).toEqual({ error: 'bad_key' });
    // Documents have no unlock-method fields.
    const extra = { ...sealed(1), title: 'plain text', salt: 'c2FsdA' };
    expect((await call('a', 'PUT', `docs/doc-1?base=0&key=${keyId}`, { wrappedKey: extra, sealedTitle: extra, content: extra })).status).toBe(200);
    expect((await call('a', 'GET', 'docs/doc-1')).body).toEqual({ id: 'doc-1', revision: 1, updatedAt: NOW, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/), wrappedKey: sealed(1), sealedTitle: sealed(1), content: sealed(1) });
  });

  it('lets only one device set up the master key', async () => {
    const { call } = await setup();
    const first = { keyId: 'mk_first_device_000', wrapped: { v: 1, method: 'recovery-code', iv: 'aXY', ct: 'Zmlyc3Q' } };
    const second = { keyId: 'mk_second_device_00', wrapped: { v: 1, method: 'recovery-code', iv: 'aXY', ct: 'c2Vjb25k' } };
    // Both devices saw no keys; the second set-up is refused and names the account's key.
    const results = await Promise.all([call('a', 'PUT', 'keys/recovery-code?base=0', first), call('a', 'PUT', 'keys/recovery-code?base=0', second)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const [winner, loser] = results[0].status === 200 ? [first, second] : [second, first];
    expect(results.find((result) => result.status === 409)!.body).toEqual({ error: 'conflict', version: 1, keyId: winner.keyId });
    // Another method cannot wrap a different key either, nor can a replacement switch keys.
    expect((await call('a', 'PUT', 'keys/passphrase?base=0', { keyId: loser.keyId, wrapped: { ...loser.wrapped, method: 'passphrase' } })).body).toEqual({ error: 'conflict', version: null, keyId: winner.keyId });
    await call('a', 'PUT', 'keys/passkey-prf?base=0', { keyId: winner.keyId, wrapped: { ...winner.wrapped, method: 'passkey-prf' } });
    expect((await call('a', 'PUT', 'keys/recovery-code?base=1', loser)).body).toEqual({ error: 'conflict', version: 1, keyId: winner.keyId });
    // Nor can the only wrapper of a method switch to another key once documents depend on it.
    expect((await call('a', 'DELETE', 'keys/passkey-prf?version=1')).status).toBe(204);
    expect((await call('a', 'PUT', 'keys/recovery-code?base=1', loser)).body).toEqual({ error: 'conflict', version: 1, keyId: winner.keyId });
    expect(((await call('a', 'GET', 'keys')).body!.keys as { keyId: string }[]).every((key) => key.keyId === winner.keyId)).toBe(true);
  });

  it('saves documents with compare-and-set revisions', async () => {
    const { call, r2 } = await setup();
    expect((await call('a', 'PUT', 'docs/doc-1?base=0', docBody(1))).body).toEqual({ revision: 1 });
    // A second create, or a write from a stale base, is a conflict that names the current revision.
    expect((await call('a', 'PUT', 'docs/doc-1?base=0', docBody(2))).body).toEqual({ error: 'conflict', revision: 1 });
    expect((await call('a', 'PUT', 'docs/doc-1?base=1', docBody(2))).body).toEqual({ revision: 2 });
    expect((await call('a', 'PUT', 'docs/doc-1?base=1', docBody(3))).body).toEqual({ error: 'conflict', revision: 2 });
    const got = await call('a', 'GET', 'docs/doc-1');
    expect(got.body).toMatchObject({ id: 'doc-1', revision: 2, content: sealed(2), sealedTitle: sealed(2), wrappedKey: sealed(2) });
    // Only the current revision's object remains; refused writes leave nothing behind.
    expect(r2.objects.size).toBe(1);
    // Other users see nothing, even with the same id.
    expect((await call('b', 'GET', 'docs/doc-1')).status).toBe(404);
    expect((await call('b', 'PUT', 'docs/doc-1?base=0', docBody(9))).body).toEqual({ revision: 1 });
    const list = await call('a', 'GET', 'docs');
    expect((list.body!.docs as { id: string }[]).map((doc) => doc.id)).toEqual(['doc-1']);
    // Deletes are revision-checked too.
    expect((await call('a', 'DELETE', 'docs/doc-1?revision=1')).body).toEqual({ error: 'conflict', revision: 2 });
    expect((await call('a', 'DELETE', 'docs/doc-1?revision=2')).status).toBe(204);
    expect((await call('a', 'DELETE', 'docs/doc-1?revision=2')).status).toBe(404);
    expect((await call('a', 'GET', 'docs/doc-1')).status).toBe(404);
    expect(r2.objects.size).toBe(1); // user_b's document
    // A deleted document is created again from the revision it was deleted at, so the browser knows
    // the new revision (base + 1) before sealing, and a device still holding revision 1 or 2 of
    // the old one gets a conflict instead of overwriting the new one.
    expect((await call('a', 'PUT', 'docs/doc-1?base=0', docBody(5))).body).toEqual({ error: 'conflict', revision: null, deletedRevision: 2 });
    expect((await call('a', 'PUT', 'docs/doc-1?base=1', docBody(5))).body).toEqual({ error: 'conflict', revision: null, deletedRevision: 2 });
    expect((await call('a', 'PUT', 'docs/doc-1?base=2', docBody(5))).body).toEqual({ revision: 3 });
    expect((await call('a', 'PUT', 'docs/doc-1?base=1', docBody(6))).body).toEqual({ error: 'conflict', revision: 3 });
    expect((await call('a', 'DELETE', 'docs/doc-1?revision=2')).body).toEqual({ error: 'conflict', revision: 3 });
    expect((await call('a', 'GET', 'docs/doc-1')).body).toMatchObject({ revision: 3, content: sealed(5) });
  });

  it('refuses a fenced write whose stored revision a database restore replaced (#662)', async () => {
    const { call, backUp } = await setup();
    const HEX = /^[a-f0-9]{64}$/;
    const first = await call('a', 'PUT', 'docs/doc-1?base=0&fence=new', docBody(1));
    expect(first.body).toEqual({ revision: 1, fingerprint: expect.stringMatching(HEX) });
    expect((await call('a', 'GET', 'docs/doc-1')).body).toMatchObject({ revision: 1, fingerprint: first.body!.fingerprint });
    const restore = backUp();
    // This device saves twice more, and keeps the fingerprint of revision 3.
    const second = await call('a', 'PUT', `docs/doc-1?base=1&fence=${first.body!.fingerprint as string}`, docBody(2));
    const third = await call('a', 'PUT', `docs/doc-1?base=2&fence=${second.body!.fingerprint as string}`, docBody(3));
    expect(third.body).toEqual({ revision: 3, fingerprint: expect.stringMatching(HEX) });
    restore();
    // Another device continues from the restored revision 1 until the counter is at 3 again.
    let head = first.body!.fingerprint as string;
    for (const base of [1, 2]) head = (await call('a', 'PUT', `docs/doc-1?base=${base}&fence=${head}`, docBody(7))).body!.fingerprint as string;
    expect(head).not.toBe(third.body!.fingerprint);
    // The first device's revision 3 is another history: a conflict naming the current one.
    expect((await call('a', 'PUT', `docs/doc-1?base=3&fence=${third.body!.fingerprint as string}`, docBody(4))).body).toEqual({ error: 'conflict', revision: 3, fingerprint: head });
    expect((await call('a', 'GET', 'docs/doc-1')).body).toMatchObject({ revision: 3, content: sealed(7) });
    // Naming the current stored revision goes through.
    expect((await call('a', 'PUT', `docs/doc-1?base=3&fence=${head}`, docBody(4))).body).toEqual({ revision: 4, fingerprint: expect.stringMatching(HEX) });
    // A stale revision number is a conflict as before, and so is a fenced write to a deleted document.
    expect((await call('a', 'PUT', `docs/doc-1?base=3&fence=${head}`, docBody(5))).body).toMatchObject({ error: 'conflict', revision: 4 });
    expect((await call('a', 'DELETE', 'docs/doc-1?revision=4')).status).toBe(204);
    expect((await call('a', 'PUT', `docs/doc-1?base=4&fence=${'0'.repeat(64)}`, docBody(5))).body).toEqual({ error: 'conflict', revision: null, deletedRevision: 4 });
    // Without a fence nothing changes for older browsers, and none is told.
    expect((await call('a', 'PUT', 'docs/doc-1?base=4', docBody(5))).body).toEqual({ revision: 5 });
    // Malformed fences, or a fingerprint for a write that names no stored revision.
    for (const query of ['base=5&fence=abc', `base=0&fence=${head}`, 'base=5&fence=']) expect((await call('a', 'PUT', `docs/doc-1?${query}`, docBody(6))).body).toEqual({ error: 'bad_fence' });
  });

  describe('master key rotation (#447)', () => {
    const OLD = 'mk_aaaaaaaaaaaaaaaaaaaaaa';
    const NEW = 'mk_aaaaaaaaaaaaaaaaaaaaaarbbbbbbbbbbbbbbbbbbbbbb';
    const recovery = { v: 1, method: 'recovery-code', salt: 'c2FsdA', iv: 'bmV3', ct: 'bmV3a2V5' };
    const rewrapped = (n: number) => ({ v: 1, iv: 'B'.repeat(16), ct: String(n).repeat(40) });

    async function account() {
      const f = await setup({ ACCOUNT_QUOTA_BYTES: '100000' });
      const old = { v: 1, method: 'recovery-code', salt: 'c2FsdA', iv: 'aXY', ct: 'Y3Q' };
      expect((await f.call('a', 'PUT', 'keys/recovery-code?base=0', { keyId: OLD, wrapped: old })).status).toBe(200);
      expect((await f.call('a', 'PUT', 'keys/passkey-prf?base=0', { keyId: OLD, wrapped: { ...old, method: 'passkey-prf' } })).status).toBe(200);
      await f.call('a', 'PUT', `docs/one?base=0&key=${OLD}`, docBody(1));
      await f.call('a', 'PUT', `docs/two?base=0&key=${OLD}`, docBody(2));
      await f.call('a', 'PUT', `docs/two?base=1&key=${OLD}`, docBody(3));
      await f.call('a', 'PUT', `docs/gone?base=0&key=${OLD}`, docBody(4));
      await f.call('a', 'DELETE', `docs/gone?revision=1&key=${OLD}`);
      return f;
    }
    const request = (docs: unknown[], extra: Record<string, unknown> = {}) => ({ fromKeyId: OLD, toKeyId: NEW, recovery, docs, ...extra });
    const all = [{ id: 'one', revision: 1, wrappedKey: rewrapped(1) }, { id: 'two', revision: 2, wrappedKey: rewrapped(2) }];

    it('wraps every document key again, switches the recovery code and drops the old methods, once', async () => {
      const { call } = await account();
      expect((await call('a', 'POST', 'rotate', request(all))).body).toEqual({ version: 2 });
      expect((await call('a', 'GET', 'keys')).body).toEqual({ keys: [{ method: 'recovery-code', keyId: NEW, version: 2, wrapped: recovery }] });
      const listed = (await call('a', 'GET', 'docs')).body!.docs as { id: string; revision: number; wrappedKey: unknown }[];
      expect(Object.fromEntries(listed.map((doc) => [doc.id, [doc.revision, doc.wrappedKey]]))).toEqual({ one: [1, rewrapped(1)], two: [2, rewrapped(2)] });
      expect((await call('a', 'GET', 'docs/two')).body).toMatchObject({ revision: 2, content: sealed(3), sealedTitle: sealed(3) });
      // A repeat after a lost answer succeeds without changing anything.
      expect((await call('a', 'POST', 'rotate', request(all))).body).toEqual({ version: 2 });
      // The old key can no longer write or delete.
      expect((await call('a', 'PUT', `docs/one?base=1&key=${OLD}`, docBody(9))).body).toEqual({ error: 'wrong_key', keyId: NEW });
      expect((await call('a', 'DELETE', `docs/one?revision=1&key=${OLD}`)).body).toEqual({ error: 'wrong_key', keyId: NEW });
      expect((await call('a', 'PUT', `docs/one?base=1&key=${NEW}`, docBody(9))).body).toEqual({ revision: 2 });
      // A passkey added afterwards must wrap the new key.
      expect((await call('a', 'PUT', 'keys/passkey-prf?base=0', { keyId: OLD, wrapped: { ...recovery, method: 'passkey-prf' } })).body).toMatchObject({ error: 'conflict', keyId: NEW });
      expect((await call('a', 'PUT', 'keys/passkey-prf?base=0', { keyId: NEW, wrapped: { ...recovery, method: 'passkey-prf' } })).body).toEqual({ version: 2 });
    });

    it('changes nothing unless the list names every live document at its revision', async () => {
      const { call, store } = await account();
      const before = { keys: await store.keys('user_a'), docs: await store.list('user_a') };
      const stale = [
        [all[0]],
        [...all, { id: 'gone', revision: 1, wrappedKey: rewrapped(4) }],
        [all[0], { ...all[1], revision: 1 }],
        [all[0], all[0]].map((doc, i) => (i ? { ...doc } : doc)),
      ];
      expect((await call('a', 'POST', 'rotate', request(stale[0]))).body).toEqual({ error: 'conflict', keyId: OLD });
      expect((await call('a', 'POST', 'rotate', request(stale[1]))).body).toEqual({ error: 'conflict', keyId: OLD });
      expect((await call('a', 'POST', 'rotate', request(stale[2]))).body).toEqual({ error: 'conflict', keyId: OLD });
      // A repeated document could stand in for a missing one.
      expect((await call('a', 'POST', 'rotate', request(stale[3]))).body).toEqual({ error: 'bad_rotation' });
      expect((await call('a', 'POST', 'rotate', request(all, { fromKeyId: 'mk_cccccccccccccccccccccc' }))).body).toEqual({ error: 'conflict', keyId: OLD });
      for (const bad of [{ toKeyId: OLD }, { toKeyId: 'short' }, { recovery: { ...recovery, method: 'passkey-prf' } }, { docs: 'all' }, { docs: [{ id: 'one', revision: 0, wrappedKey: rewrapped(1) }] }]) {
        expect((await call('a', 'POST', 'rotate', request(all, bad))).body).toEqual({ error: 'bad_rotation' });
      }
      expect((await call('a', 'PUT', 'rotate', request(all))).status).toBe(405);
      expect({ keys: await store.keys('user_a'), docs: await store.list('user_a') }).toEqual(before);
    });

    it('the store itself refuses a document listed twice, which could stand in for a missing one (#790)', async () => {
      const { store } = await account();
      const before = { keys: await store.keys('user_a'), docs: await store.list('user_a') };
      const one = { id: 'one', revision: 1, wrappedKey: JSON.stringify(rewrapped(1)) };
      const rotation = { fromKeyId: OLD, toKeyId: NEW, recovery: JSON.stringify(recovery), docs: [one, { ...one, wrappedKey: JSON.stringify(rewrapped(2)) }] };
      expect(await store.rotate('user_a', rotation, 0)).toEqual({ ok: false, reason: 'conflict', keyId: OLD });
      expect({ keys: await store.keys('user_a'), docs: await store.list('user_a') }).toEqual(before);
    });

    it('rolls back everything when a step fails midway', async () => {
      const { call, store, d1 } = await account();
      const before = { keys: await store.keys('user_a'), docs: await store.list('user_a') };
      d1.db.exec(`CREATE TEMP TRIGGER fail_rotation BEFORE DELETE ON account_keys BEGIN SELECT RAISE(ABORT, 'injected'); END`);
      await expect(call('a', 'POST', 'rotate', request(all))).rejects.toThrow();
      expect({ keys: await store.keys('user_a'), docs: await store.list('user_a') }).toEqual(before);
    });

    it('refuses a save that was checked against the old key just before the rotation landed', async () => {
      const { call, d1, store } = await account();
      let raced = false;
      // The route reads the account's keys first; the rotation lands right after that read.
      d1.afterAll = async () => {
        if (raced) return;
        raced = true;
        d1.afterAll = undefined;
        expect((await call('a', 'POST', 'rotate', request(all))).body).toEqual({ version: 2 });
      };
      expect((await call('a', 'PUT', `docs/one?base=1&key=${OLD}`, docBody(9))).body).toEqual({ error: 'wrong_key', keyId: NEW });
      expect(raced).toBe(true);
      expect((await store.list('user_a')).find((doc) => doc.id === 'one')).toMatchObject({ revision: 1, wrappedKey: JSON.stringify(rewrapped(1)) });
    });

    it('is refused while the account has Live Share copies, whose keys the old key wraps', async () => {
      const { call, d1, store } = await account();
      const columns = (d1.db.prepare(`PRAGMA table_info(live_share_versions)`).all() as { name: string; notnull: number }[]).filter((c) => c.notnull);
      d1.db.prepare(`INSERT INTO live_share_versions (${columns.map((c) => c.name).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(...columns.map((c) => (c.name === 'owner_id' ? 'user_a' : c.name.endsWith('_at') || ['revision', 'epoch', 'size'].includes(c.name) ? 1 : 'a'.repeat(32))));
      expect((await call('a', 'POST', 'rotate', request(all))).body).toEqual({ error: 'live_share_present' });
      expect((await store.keys('user_a')).map((key) => key.key_id)).toEqual([OLD, OLD]);
    });

    it('rotates 2,000 documents in one request', async () => {
      const { call, d1, store } = await account();
      const insert = d1.db.prepare(`INSERT INTO account_docs (owner_id, id, revision, size, wrapped_key, sealed_title, object_key, updated_at) VALUES ('user_a', ?, 1, 10, '{}', '{}', ?, 0)`);
      d1.db.exec('DELETE FROM account_docs');
      const many = Array.from({ length: 2000 }, (_, i) => ({ id: `doc-${i}`, revision: 1, wrappedKey: rewrapped(i % 10) }));
      for (const doc of many) insert.run(doc.id, `a/user_a/${doc.id}/1`);
      const started = performance.now();
      expect((await call('a', 'POST', 'rotate', request(many))).body).toEqual({ version: 2 });
      expect(performance.now() - started).toBeLessThan(2000);
      const docs = await store.list('user_a');
      expect(docs.every((doc) => doc.wrappedKey === JSON.stringify(rewrapped(Number(doc.id.slice(4)) % 10)))).toBe(true);
    });
  });

  it('keeps a deleted document deleted for a write that says so (#616)', async () => {
    const { call, r2 } = await setup();
    const put = (base: number, keepDeleted = true) => call('a', 'PUT', `docs/doc-1?base=${base}${keepDeleted ? '&keepDeleted=1' : ''}`, docBody(5));
    // It still creates a new document and saves a live one.
    expect((await put(0)).body).toEqual({ revision: 1 });
    expect((await put(1)).body).toEqual({ revision: 2 });
    await call('a', 'DELETE', 'docs/doc-1?revision=2');
    for (const base of [0, 1, 2]) expect((await put(base)).body).toEqual({ error: 'conflict', revision: null, deletedRevision: 2 });
    expect((await call('a', 'GET', 'docs/doc-1')).status).toBe(404);
    expect(r2.objects.size).toBe(0);
    // Without it, as older sites send, the document is created again.
    expect((await put(2, false)).body).toEqual({ revision: 3 });
  });

  it('round-trips real browser encryption, including a recreated document', async () => {
    const { call } = await setup();
    const masterKey = await generateKey();
    const save = async (base: number, text: string) => {
      const documentKey = await generateKey();
      const body = {
        wrappedKey: await wrapDocumentKey(masterKey, documentKey, 'doc-1'),
        sealedTitle: await sealDocument(documentKey, 'doc-1', base + 1, 'title', 'Title'),
        content: await sealDocument(documentKey, 'doc-1', base + 1, 'content', text),
      };
      return call('a', 'PUT', `docs/doc-1?base=${base}`, body);
    };
    const read = async () => {
      const doc = (await call('a', 'GET', 'docs/doc-1')).body as { revision: number; wrappedKey: never; content: never };
      const documentKey = await unwrapDocumentKey(masterKey, doc.wrappedKey, 'doc-1');
      return openDocument(documentKey, 'doc-1', doc.revision, 'content', doc.content);
    };
    expect((await save(0, 'first')).body).toEqual({ revision: 1 });
    expect(await read()).toBe('first');
    await call('a', 'DELETE', 'docs/doc-1?revision=1');
    const conflict = (await save(0, 'again')).body as { deletedRevision: number };
    expect((await save(conflict.deletedRevision, 'again')).body).toEqual({ revision: 2 });
    expect(await read()).toBe('again');
  });

  it('refuses malformed requests', async () => {
    const { call } = await setup();
    expect((await call('a', 'PUT', 'docs/doc-1', docBody())).body).toEqual({ error: 'bad_revision' });
    expect((await call('a', 'PUT', 'docs/doc-1?base=-1', docBody())).status).toBe(400);
    expect((await call('a', 'PUT', 'docs/doc-1?base=0', { ...docBody(), content: 'plain text' })).body).toEqual({ error: 'bad_document' });
    expect((await call('a', 'PUT', 'docs/doc-1?base=0', '{broken')).status).toBe(400);
    expect((await call('a', 'PUT', 'docs/bad%20id?base=0', docBody())).status).toBe(404);
    expect((await call('a', 'GET', 'docs/doc-1/extra')).status).toBe(404);
    expect((await call('a', 'POST', 'docs')).status).toBe(405);
    expect((await call('a', 'DELETE', 'docs/doc-1?revision=0')).status).toBe(400);
  });

  it('enforces the storage quota, except for unlimited users, and the per-document size', async () => {
    const { call } = await setup({ ACCOUNT_MAX_DOC_BYTES: '1000' });
    // Each body counts its content envelope (about 50 bytes plus its ciphertext) and the wrapped
    // key and sealed title (about 85 bytes each).
    expect((await call('a', 'PUT', 'docs/one?base=0', docBody(1, 200))).status).toBe(200);
    const over = await call('a', 'PUT', 'docs/two?base=0', docBody(2, 200));
    expect(over.status).toBe(413);
    expect(over.body).toMatchObject({ error: 'quota_exceeded', quotaBytes: 600 });
    // Replacing a document counts its new size, not both.
    expect((await call('a', 'PUT', 'docs/one?base=1', docBody(3, 250))).status).toBe(200);
    expect((await call('a', 'PUT', 'docs/one?base=2', docBody(3, 2000))).body).toEqual({ error: 'too_large' });
    // A replacement over the quota reports what is stored now, the old revision included.
    const used = (await call('a', 'GET', 'docs')).body!.usedBytes as number;
    expect((await call('a', 'PUT', 'docs/one?base=2', docBody(3, 700))).body).toEqual({ error: 'quota_exceeded', usedBytes: used, quotaBytes: 600 });
    // The sealed title counts too: a short document with a huge title does not slip past the quota.
    expect((await call('a', 'PUT', 'docs/titled?base=0', { ...docBody(4, 10), sealedTitle: sealed(4, 300) })).body).toMatchObject({ error: 'quota_exceeded' });
    expect((await call('owner', 'PUT', 'docs/one?base=0', docBody(1, 200))).status).toBe(200);
    expect((await call('owner', 'PUT', 'docs/two?base=0', docBody(2, 200))).status).toBe(200);
    expect((await call('owner', 'GET', 'docs')).body).toMatchObject({ quotaBytes: null });
  });

  it('refuses new documents at the document limit until one is deleted (#593)', async () => {
    const { call, r2 } = await setup({ ACCOUNT_QUOTA_BYTES: '100000', ACCOUNT_DOCUMENT_LIMIT: '2' });
    expect((await call('a', 'PUT', 'docs/one?base=0', docBody(1))).status).toBe(200);
    expect((await call('a', 'PUT', 'docs/two?base=0', docBody(1))).status).toBe(200);
    const refused = { status: 403, body: { error: 'document_limit', documentLimit: 2 } };
    expect(await call('a', 'PUT', 'docs/three?base=0', docBody(1))).toEqual(refused);
    expect(r2.objects.size).toBe(2); // The refused upload left nothing behind.
    // Documents already there stay readable, savable and deletable, and a stale create is a conflict.
    expect((await call('a', 'GET', 'docs/one')).status).toBe(200);
    expect((await call('a', 'PUT', 'docs/one?base=1', docBody(2))).body).toEqual({ revision: 2 });
    expect((await call('a', 'PUT', 'docs/one?base=0', docBody(3))).body).toEqual({ error: 'conflict', revision: 2 });
    // Deleting one makes room for exactly one.
    expect((await call('a', 'DELETE', 'docs/one?revision=2')).status).toBe(204);
    expect((await call('a', 'PUT', 'docs/three?base=0', docBody(1))).body).toEqual({ revision: 1 });
    expect(await call('a', 'PUT', 'docs/four?base=0', docBody(1))).toEqual(refused);
    // Creating the deleted one again needs room too; a stale create still names its revision.
    expect((await call('a', 'PUT', 'docs/one?base=0', docBody(3))).body).toEqual({ error: 'conflict', revision: null, deletedRevision: 2 });
    expect(await call('a', 'PUT', 'docs/one?base=2', docBody(3))).toEqual(refused);
    expect((await call('a', 'DELETE', 'docs/two?revision=1')).status).toBe(204);
    expect((await call('a', 'PUT', 'docs/one?base=2', docBody(3))).body).toEqual({ revision: 3 });
    expect((await call('a', 'GET', 'docs')).body!.docs).toHaveLength(2);
    // Other users have their own count, and the owner plan has no limit.
    expect((await call('b', 'PUT', 'docs/three?base=0', docBody(1))).status).toBe(200);
    for (const id of ['one', 'two', 'three']) expect((await call('owner', 'PUT', `docs/${id}?base=0`, docBody(1))).status).toBe(200);
  });

  it('bounds live and deleted documents together at five times the limit', async () => {
    const { call } = await setup({ ACCOUNT_QUOTA_BYTES: '100000', ACCOUNT_DOCUMENT_LIMIT: '1' });
    for (const id of ['one', 'two', 'three', 'four', 'five']) {
      expect((await call('a', 'PUT', `docs/${id}?base=0`, docBody(1))).status).toBe(200);
      expect((await call('a', 'DELETE', `docs/${id}?revision=1`)).status).toBe(204);
    }
    const total = { status: 403, body: { error: 'document_limit', documentLimit: 5, deletedIncluded: true } };
    expect(await call('a', 'PUT', 'docs/six?base=0', docBody(1))).toEqual(total);
    // A deleted one can still be created again: that adds nothing to the total.
    expect((await call('a', 'PUT', 'docs/one?base=1', docBody(2))).body).toEqual({ revision: 2 });
    expect((await call('a', 'PUT', 'docs/two?base=1', docBody(2))).body).toEqual({ error: 'document_limit', documentLimit: 1 });
    // Now both limits are reached (one live, four deleted). A new document gets the one that
    // deleting does not solve, and deleting indeed changes nothing (#623).
    expect(await call('a', 'PUT', 'docs/six?base=0', docBody(1))).toEqual(total);
    expect((await call('a', 'DELETE', 'docs/one?revision=2')).status).toBe(204);
    expect(await call('a', 'PUT', 'docs/six?base=0', docBody(1))).toEqual(total);
  });

  it('keeps an account that is already over a lowered limit usable', async () => {
    const { call, config } = await setup({ ACCOUNT_QUOTA_BYTES: '100000' });
    for (const id of ['one', 'two', 'three']) expect((await call('a', 'PUT', `docs/${id}?base=0`, docBody(1))).status).toBe(200);
    config.maxDocuments = 1;
    const refused = { error: 'document_limit', documentLimit: 1 };
    expect((await call('a', 'PUT', 'docs/four?base=0', docBody(1))).body).toEqual(refused);
    expect((await call('a', 'GET', 'docs/three')).status).toBe(200);
    expect((await call('a', 'PUT', 'docs/three?base=1', docBody(2))).body).toEqual({ revision: 2 });
    // Deleting makes room only once the account is below the limit.
    expect((await call('a', 'DELETE', 'docs/three?revision=2')).status).toBe(204);
    expect((await call('a', 'PUT', 'docs/three?base=2', docBody(3))).body).toEqual(refused);
    for (const id of ['one', 'two']) expect((await call('a', 'DELETE', `docs/${id}?revision=1`)).status).toBe(204);
    expect((await call('a', 'PUT', 'docs/three?base=2', docBody(3))).body).toEqual({ revision: 3 });
  });

  it('asks to try again when another request made room after the limit refused a save', async () => {
    const { call, r2 } = await setup({ ACCOUNT_QUOTA_BYTES: '100000', ACCOUNT_DOCUMENT_LIMIT: '1' });
    expect((await call('a', 'PUT', 'docs/one?base=0', docBody(1))).status).toBe(200);
    // The delete lands between the refusal and the look at why: when the refused object is released.
    const remove = r2.delete.bind(r2);
    r2.delete = async (keys: string | string[]) => {
      r2.delete = remove;
      await remove(keys);
      expect((await call('a', 'DELETE', 'docs/one?revision=1')).status).toBe(204);
    };
    expect(await call('a', 'PUT', 'docs/two?base=0', docBody(2))).toEqual({ status: 503, body: { error: 'try_again' } });
    expect((await call('a', 'PUT', 'docs/two?base=0', docBody(2))).body).toEqual({ revision: 1 });
  });

  it('reports the storage quota, not the document limit, while there is room for documents', async () => {
    const { call } = await setup({ ACCOUNT_DOCUMENT_LIMIT: '2' });
    expect((await call('a', 'PUT', 'docs/one?base=0', docBody(1, 200))).status).toBe(200);
    expect((await call('a', 'PUT', 'docs/two?base=0', docBody(2, 200))).body).toMatchObject({ error: 'quota_exceeded' });
  });

  it('keeps the document limit when two new documents race', async () => {
    const { call, r2 } = await setup({ ACCOUNT_QUOTA_BYTES: '100000', ACCOUNT_DOCUMENT_LIMIT: '1' });
    // Both uploads are in R2 before either one's row is written.
    const put = r2.put.bind(r2);
    let release: () => void = () => {};
    const both = new Promise<void>((resolve) => (release = resolve));
    let uploads = 0;
    r2.put = async (key: string, value: Uint8Array) => {
      await put(key, value);
      if (++uploads === 2) release();
      await both;
    };
    const results = await Promise.all([call('a', 'PUT', 'docs/one?base=0', docBody(1)), call('a', 'PUT', 'docs/two?base=0', docBody(2))]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 403]);
    expect((await call('a', 'GET', 'docs')).body!.docs).toHaveLength(1);
  });

  it('limits requests per user, not per address, and never the owner', async () => {
    const asked: string[] = [];
    const { call } = await setup({}, { allow: async (kind, key) => (asked.push(`${kind} ${key}`), key !== 'user_a') });
    for (const [method, path] of [['GET', 'keys'], ['GET', 'docs'], ['GET', 'docs/one'], ['PUT', 'docs/one?base=0'], ['DELETE', 'docs/one?revision=1']] as const) {
      expect(await call('a', method, path, method === 'PUT' ? docBody(1) : undefined)).toEqual({ status: 429, body: { error: 'rate_limited' } });
    }
    expect((await call('b', 'GET', 'docs')).status).toBe(200);
    expect(new Set(asked)).toEqual(new Set(['account user_a', 'account user_b']));
    asked.length = 0;
    expect((await call('owner', 'GET', 'docs')).status).toBe(200);
    // Nobody is counted before their token is checked.
    expect((await call(null, 'GET', 'docs')).status).toBe(401);
    expect((await call('stranger', 'GET', 'docs')).status).toBe(403);
    expect(asked).toEqual([]);
  });

  it('asks the Worker\'s ACCOUNT_LIMITER binding, and works without it', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(TEST_JWKS)));
    const env: Env = { DB: new SqliteD1(), BLOBS: new MemoryR2(), AUTH_ISSUER: TEST_ISSUER, AUTH_ALLOWED_USERS: 'user_a' };
    const token = await testToken('user_a', Date.now());
    const list = async (extra: Partial<Env>) => (await worker.fetch(new Request(`${TEST_API}/account/docs`, { headers: { Authorization: `Bearer ${token}` } }), { ...env, ...extra })).status;
    expect(await list({})).toBe(200);
    const asked: string[] = [];
    const limiter = (success: boolean) => ({ limit: async ({ key }: { key: string }) => (asked.push(key), { success }) });
    expect(await list({ ACCOUNT_LIMITER: limiter(true) })).toBe(200);
    expect(await list({ ACCOUNT_LIMITER: limiter(false) })).toBe(429);
    expect(asked).toEqual(['user_a', 'user_a']);
  });

  it('reads a document that is saved again mid-read', async () => {
    const { call, r2 } = await setup();
    await call('a', 'PUT', 'docs/doc-1?base=0', docBody(1));
    // The save lands between the row read and the object read of the GET.
    const get = r2.get.bind(r2);
    let raced = false;
    r2.get = async (key: string) => {
      if (!raced) {
        raced = true;
        await call('a', 'PUT', 'docs/doc-1?base=1', docBody(2));
      }
      return get(key);
    };
    expect((await call('a', 'GET', 'docs/doc-1')).body).toMatchObject({ revision: 2, content: sealed(2) });
  });

  it('refuses to save an upload whose claim a cleanup already collected', async () => {
    const { call, r2, store } = await setup();
    await call('a', 'PUT', 'docs/doc-1?base=0', docBody(1));
    // A cleanup runs between the upload and the row switch, an hour after the claim was made.
    const put = r2.put.bind(r2);
    r2.put = async (key: string, value: Uint8Array) => {
      await put(key, value);
      await store.sweep(NOW + 3_600_001, 3_600_000, 10);
    };
    expect((await call('a', 'PUT', 'docs/doc-1?base=1', docBody(2))).body).toEqual({ error: 'try_again' });
    r2.put = put;
    expect((await call('a', 'GET', 'docs/doc-1')).body).toMatchObject({ revision: 1, content: sealed(1) });
  });

  it('never commits an upload that a cleanup has already picked for deletion', async () => {
    const { call, r2, store } = await setup();
    await call('a', 'PUT', 'docs/doc-1?base=0', docBody(1));
    // The cleanup selects the upload's claim, then its R2 delete stalls while the write resumes.
    const put = r2.put.bind(r2);
    const remove = r2.delete.bind(r2);
    let release: () => void = () => {};
    const stalled = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    r2.delete = async (keys: string | string[]) => {
      if (first) {
        first = false;
        await stalled;
      }
      return remove(keys);
    };
    let sweeping: Promise<number> | undefined;
    r2.put = async (key: string, value: Uint8Array) => {
      await put(key, value);
      sweeping = store.sweep(NOW + 3_600_001, 3_600_000, 10);
      await new Promise((resolve) => setTimeout(resolve, 0)); // The sweep reaches its R2 delete.
    };
    expect((await call('a', 'PUT', 'docs/doc-1?base=1', docBody(2))).body).toEqual({ error: 'try_again' });
    release();
    await sweeping;
    r2.put = put;
    r2.delete = remove;
    expect((await call('a', 'GET', 'docs/doc-1')).body).toMatchObject({ revision: 1, content: sealed(1) });
  });

  it('keeps the quota when two saves race', async () => {
    const { call } = await setup();
    const results = await Promise.all([call('a', 'PUT', 'docs/one?base=0', docBody(1, 200)), call('a', 'PUT', 'docs/two?base=0', docBody(2, 200))]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 413]);
    expect(((await call('a', 'GET', 'docs')).body!.usedBytes as number) <= 600).toBe(true);
  });

  it('retries R2 deletes that failed, and cleans up abandoned uploads', async () => {
    const { call, r2, store } = await setup();
    await call('a', 'PUT', 'docs/doc-1?base=0', docBody(1));
    const original = r2.delete.bind(r2);
    r2.delete = async () => {
      throw new Error('R2 unavailable');
    };
    expect((await call('a', 'PUT', 'docs/doc-1?base=1', docBody(2))).status).toBe(200);
    expect((await call('a', 'DELETE', 'docs/doc-1?revision=2')).status).toBe(204);
    expect(r2.objects.size).toBe(2); // Both revisions are still in R2, but claimed for cleanup.
    r2.delete = original;
    expect(await store.sweep(NOW, 3_600_000, 10)).toBe(2);
    expect(r2.objects.size).toBe(0);
    expect(await store.sweep(NOW, 3_600_000, 10)).toBe(0); // The claims went with the objects.
    // An upload that never reached its row (the Worker died mid-write) is removed after an hour.
    await r2.put('a/user_a/doc-2/1-x', new Uint8Array(1));
    await (store as unknown as { db: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } } }).db
      .prepare('INSERT INTO account_orphans (object_key, since) VALUES (?, ?)')
      .bind('a/user_a/doc-2/1-x', NOW)
      .run();
    expect(await store.sweep(NOW + 60_000, 3_600_000, 10)).toBe(0);
    expect(await store.sweep(NOW + 3_600_001, 3_600_000, 10)).toBe(1);
    expect(r2.objects.size).toBe(0);
  });

  it('answers 404 while account storage or sign-in is not configured', async () => {
    const response = await handle(new Request('https://api.typebridge.net/api/v1/account/docs', { headers: { Origin: 'https://typebridge.net' } }), {
      store: new MemoryStore(), config: parseConfig({}), now: () => NOW, randomBytes: (n) => new Uint8Array(n),
    });
    expect(response.status).toBe(404);
  });
});
