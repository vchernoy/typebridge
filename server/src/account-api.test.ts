import { describe, expect, it } from 'vitest';
import { handle, parseConfig, type Deps } from './api';
import { parseAccountConfig } from './account-api';
import { AccountStore } from './account-store';
import { MemoryStore } from './store';
import { MemoryR2, SqliteD1 } from './test-helpers';
import type { AuthConfig, KeySource } from './auth';
import { generateKey, openDocument, sealDocument, unwrapDocumentKey, wrapDocumentKey } from '../../src/account/keys';

// Session tokens are checked in auth.test.ts; here a stub key source accepts a fixed set of
// signed tokens, so these tests focus on the account routes.
const ISSUER = 'https://clerk.example.test';
const NOW = Date.UTC(2026, 11, 3, 12);
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const json = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));

const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
const keys: KeySource = { keys: async () => [{ kty: 'RSA', n: publicJwk.n, e: publicJwk.e, kid: 'k1', alg: 'RS256' }] };
async function token(sub: string): Promise<string> {
  const s = Math.floor(NOW / 1000);
  const head = `${json({ alg: 'RS256', kid: 'k1' })}.${json({ iss: ISSUER, sub, exp: s + 60, azp: 'https://typebridge.net' })}`;
  return `${head}.${b64url(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(head))))}`;
}

const sealed = (n = 1, ctLength = 40) => ({ v: 1, iv: 'A'.repeat(16), ct: String(n).repeat(ctLength) });
const docBody = (n = 1, ctLength = 40) => ({ wrappedKey: sealed(n), sealedTitle: sealed(n), content: sealed(n, ctLength) });

async function setup(env: Record<string, string> = {}) {
  const auth: AuthConfig = { issuer: ISSUER, authorizedParties: ['https://typebridge.net'], allowedUsers: ['user_a', 'user_b', 'user_owner'] };
  const r2 = new MemoryR2();
  let suffix = 0;
  const deps: Deps = {
    store: new MemoryStore(),
    config: parseConfig({}),
    now: () => NOW,
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    auth: { config: auth, keys },
    account: { store: new AccountStore(new SqliteD1(), r2, () => String(++suffix)), config: parseAccountConfig({ ACCOUNT_QUOTA_BYTES: '600', ACCOUNT_UNLIMITED_USERS: 'user_owner', ...env }) },
  };
  const tokens = { a: await token('user_a'), b: await token('user_b'), owner: await token('user_owner'), stranger: await token('user_x') };
  const call = async (who: keyof typeof tokens | null, method: string, path: string, body?: unknown) => {
    const response = await handle(
      new Request(`https://api.typebridge.net/api/v1/account/${path}`, {
        method,
        headers: { Origin: 'https://typebridge.net', ...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      }),
      deps,
    );
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : undefined };
  };
  return { call, r2, store: deps.account!.store };
}

describe('account API (#435)', () => {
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

  it('round-trips real browser encryption, including a recreated document', async () => {
    const { call } = await setup();
    const masterKey = await generateKey();
    const save = async (base: number, text: string) => {
      const documentKey = await generateKey();
      const body = {
        wrappedKey: await wrapDocumentKey(masterKey, documentKey, 'doc-1'),
        sealedTitle: await sealDocument(documentKey, 'doc-1', base + 1, 'Title'),
        content: await sealDocument(documentKey, 'doc-1', base + 1, text),
      };
      return call('a', 'PUT', `docs/doc-1?base=${base}`, body);
    };
    const read = async () => {
      const doc = (await call('a', 'GET', 'docs/doc-1')).body as { revision: number; wrappedKey: never; content: never };
      const documentKey = await unwrapDocumentKey(masterKey, doc.wrappedKey, 'doc-1');
      return openDocument(documentKey, 'doc-1', doc.revision, doc.content);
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
