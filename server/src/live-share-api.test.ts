import { describe, expect, test } from 'vitest';
import worker, { LIVE_CLEANUP_BATCH, LIVE_CLEANUP_ROUNDS, type Env } from './worker';
import type { D1Like } from './store';
import { randomBytes } from 'node:crypto';
import { accountTestServer, TEST_LIVE_INCARNATION, TEST_API, testToken } from './test-account-server';
import { handle, sha256Hex } from './api';
import { VERSIONS_MAX, VERSIONS_MAX_BYTES, versionsToDrop } from '../../src/editor/version-policy';
import { LIVE_MAX_DOC_BYTES, LIVE_MAX_DOCUMENTS, LIVE_MAX_REVISION, LIVE_MAX_UPLOAD_CLAIMS, LIVE_SWEEP_RETRY_MS, LiveShareStore } from './live-share-store';

const ID = () => randomBytes(16).toString('hex');
const TOKEN = () => randomBytes(32).toString('base64url');
const KEY_ID = ID();
const INITIAL = 1_700_000_000_000;
type Head = { generation: string; revision: number; commitId: string; epoch: number };
const fields = ({ generation, revision, commitId, epoch }: Head) => ({ generation, revision, commitId, epoch });
const scope = ({ generation, epoch }: Head, originalId: string) => ({ generation, epoch, originalId });
const params = (h: Head) => new URLSearchParams({ generation: h.generation, revision: String(h.revision), commitId: h.commitId, epoch: String(h.epoch) }).toString();
const wrap = () => ({ v: 1, iv: randomBytes(12).toString('base64url'), ct: randomBytes(48).toString('base64url') });
const cipher = () => ({ v: 1, iv: randomBytes(12).toString('base64url'), ct: randomBytes(50).toString('base64url') });
const next = () => ({ nextCommitId: ID(), content: cipher() });
type Reply = { status: number; body: Record<string, unknown>; headers: Headers };

async function fixture(enabled = true) {
  let now = INITIAL;
  const env = accountTestServer({ now: () => now });
  if (enabled) env.deps.liveShare = new LiveShareStore(env.d1, env.r2, ID, TEST_LIVE_INCARNATION);
  const owner = 'Bearer ' + await testToken('user_a', now, { seconds: 10_000_000 });
  const other = 'Bearer ' + await testToken('user_b', now, { seconds: 10_000_000 });
  async function request(path: string, method: string, auth?: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const r = await env.fetch(TEST_API + path, { method, headers: { ...(auth ? { Authorization: auth } : {}), 'Content-Type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() as Record<string, unknown>, headers: r.headers };
  }
  const setup = await request('/account/keys/recovery-code?base=0', 'PUT', owner, { wrapped: { method: 'recovery-code', ...wrap() }, keyId: KEY_ID });
  expect(setup.status).toBe(200);
  const originalId = ID();
  expect((await request('/account/docs/' + originalId + '?base=0&key=' + KEY_ID, 'PUT', owner, { wrappedKey: wrap(), sealedTitle: wrap(), content: cipher() })).status).toBe(200);
  const privateHead = await request('/account/docs/' + originalId, 'GET', owner);
  const original = { id: originalId, revision: 1, fingerprint: privateHead.body.fingerprint };
  const liveObjects = () => [...env.r2.objects.keys()].filter((k) => k.startsWith('live/')).length;
  async function grant(role: 'view' | 'edit' = 'edit', token = TOKEN(), expiresAt = now + 60_000) {
    return { token, value: { tokenHash: await sha256Hex(token), role, expiresAt, wrappedKey: wrap(), keyId: KEY_ID } };
  }
  async function create(role: 'view' | 'edit' = 'edit', token?: string, expiresAt?: number) {
    const doc = ID(), generation = ID(), g = await grant(role, token, expiresAt), encrypted = next();
    const result = await request('/live/' + doc, 'POST', owner, { generation, original, ...g.value, ...encrypted });
    expect(result.status).toBe(201);
    return { doc, path: '/live/' + doc, head: result.body as Head, auth: 'Live ' + g.token, token: g.token, grant: g, encrypted, result };
  }
  return { ...env, owner, other, request, create, grant, original, liveObjects, advance: (ms: number) => { now += ms; }, now: () => now };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((yes) => { resolve = yes; });
  return { resolve, promise };
}

describe('Live Share Worker handler with the real D1 schema/SQL (#692)', () => {
  test('rotation fences a Live Share create that was checked under the old key before upload', async () => {
    const f = await fixture(), doc = ID(), generation = ID(), g = await f.grant(), encrypted = next();
    const entered = deferred(), resume = deferred(), put = f.r2.put.bind(f.r2);
    f.r2.put = async (key, value) => { if (key.startsWith('live/')) { entered.resolve(); await resume.promise; } await put(key, value); };
    const stalled = f.request('/live/' + doc, 'POST', f.owner, { generation, original: f.original, ...g.value, ...encrypted });
    await entered.promise;
    const newKey = ID();
    const rotation = await f.request('/account/rotate', 'POST', f.owner, {
      fromKeyId: KEY_ID, toKeyId: newKey, recovery: { ...wrap(), method: 'recovery-code' },
      docs: [{ id: f.original.id, revision: f.original.revision, wrappedKey: wrap() }],
    });
    resume.resolve();
    expect(rotation.status).toBe(200);
    expect(await stalled).toMatchObject({ status: 409, body: { error: 'wrong_key' } });
    expect(f.liveObjects()).toBe(0);
    expect(await f.request('/live/' + doc, 'GET', f.owner)).toMatchObject({ status: 404 });
    const original = await f.request('/account/docs/' + f.original.id, 'GET', f.owner);
    const retry = await f.request('/live/' + doc, 'POST', f.owner, { generation, original: { ...f.original, fingerprint: original.body.fingerprint },
      ...g.value, keyId: newKey, wrappedKey: wrap(), ...next() });
    expect(retry.status).toBe(201);
    expect(f.liveObjects()).toBe(1);
  });

  test('a create whose original is saved during the upload is refused for the original, not for the key', async () => {
    const f = await fixture(), doc = ID(), g = await f.grant();
    const entered = deferred(), resume = deferred(), put = f.r2.put.bind(f.r2);
    f.r2.put = async (key, value) => { if (key.startsWith('live/')) { entered.resolve(); await resume.promise; } await put(key, value); };
    const stalled = f.request('/live/' + doc, 'POST', f.owner, { generation: ID(), original: f.original, ...g.value, ...next() });
    await entered.promise;
    const saved = await f.request('/account/docs/' + f.original.id + '?base=1&key=' + KEY_ID, 'PUT', f.owner,
      { wrappedKey: wrap(), sealedTitle: wrap(), content: cipher() });
    resume.resolve();
    expect(saved.status).toBe(200);
    expect(await stalled).toMatchObject({ status: 409, body: { error: 'cannot_create' } });
    expect(f.liveObjects()).toBe(0);
  });

  test('rotation fails if the live copy commits first', async () => {
    const f = await fixture(), a = await f.create();
    const rotated = await f.request('/account/rotate', 'POST', f.owner, {
      fromKeyId: KEY_ID, toKeyId: ID(), recovery: { ...wrap(), method: 'recovery-code' },
      docs: [{ id: f.original.id, revision: f.original.revision, wrappedKey: wrap() }],
    });
    expect(rotated).toMatchObject({ status: 409, body: { error: 'live_share_present' } });
    expect((await f.request(a.path, 'GET', f.owner)).status).toBe(200);
  });

  test('cross-origin API permits only the deployed site Origin, never credentials', async () => {
    const f = await fixture(), a = await f.create();
    const target = TEST_API + a.path;
    // Invoke the real handler directly: accountTestServer.fetch normalizes Origin.
    const preflight = await handle(new Request(target, { method: 'OPTIONS', headers: {
      Origin: 'https://typebridge.net', 'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': 'authorization,content-type',
    } }), f.deps);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('https://typebridge.net');
    expect(preflight.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
    const good = await handle(new Request(target, { headers: { Origin: 'https://typebridge.net', Authorization: a.auth } }), f.deps);
    expect(good.status).toBe(200);
    expect(good.headers.get('Vary')).toBe('Origin');
    expect(good.headers.get('Cache-Control')).toBe('no-store');
    expect(good.headers.get('Access-Control-Allow-Origin')).toBe('https://typebridge.net');
    for (const origin of ['https://evil.example', 'null', 'https://api.typebridge.net']) {
      const denied = await handle(new Request(target, { headers: { Origin: origin, Authorization: a.auth } }), f.deps);
      expect(denied.status).toBe(403);
      expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }
  });

  test('existing invitation membership gates guest reads and the final upload CAS; explicit revoked grants stay closed on readmission', async () => {
    const f = await fixture(), a = await f.create();
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(200);
    const prior = f.deps.auth!.config.allowedUsers.slice();
    // Emulate a configuration change while an already accepted upload is held.
    const entered = deferred(), resume = deferred();
    const originalPut = f.r2.put.bind(f.r2);
    f.r2.put = async (key, value) => { entered.resolve(); await resume.promise; await originalPut(key, value); };
    const stalled = f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() });
    await entered.promise;
    f.deps.auth!.config.allowedUsers = prior.filter(user => user !== 'user_a');
    resume.resolve();
    expect((await stalled).status).not.toBe(200);
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(404);
    expect((await f.request(a.path + '/content?' + params(a.head), 'GET', a.auth)).status).toBe(404);
    expect((await f.request(a.path, 'GET', f.owner)).status).toBe(403);
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() })).status).toBe(404);
    f.deps.auth!.config.allowedUsers = [];
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(404);
    expect(f.d1.db.prepare('SELECT revision FROM live_share_docs WHERE id=?').get(a.doc)).toEqual({ revision: 1 });
    // Readmission is an operator action: durably close all old grants while
    // the account is excluded and old Worker traffic has been drained.
    f.d1.db.prepare('UPDATE live_share_docs SET token_hash=NULL,role=NULL,expires_at=NULL WHERE owner_id=? AND token_hash IS NOT NULL').run('user_a');
    f.deps.auth!.config.allowedUsers = prior;
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(404);
    expect((await f.request(a.path, 'GET', f.owner)).status).toBe(200);
  });

  test('feature off by default; same-origin, authentication, owner identity, and separate private data', async () => {
    const disabled = await fixture(false);
    expect((await disabled.request('/live/' + ID(), 'GET', disabled.owner)).status).toBe(404);
    const f = await fixture();
    const privateDoc = ID();
    expect((await f.request('/account/docs/' + privateDoc + '?base=0&key=' + KEY_ID, 'PUT', f.owner,
      { wrappedKey: wrap(), sealedTitle: wrap(), content: cipher() })).status).toBe(200);
    const before = f.d1.db.prepare('SELECT * FROM account_docs').all();
    const a = await f.create(), b = await f.create();
    expect((await f.request(a.path, 'GET')).status).toBe(401);
    expect((await f.request(a.path, 'GET', f.other)).status).toBe(404);
    expect((await f.request(a.path, 'GET', 'Live invalid')).status).toBe(404);
    expect((await f.request(a.path, 'GET', 'Live ' + TOKEN())).status).toBe(404);
    expect((await f.request(b.path, 'GET', a.auth)).status).toBe(404);
    expect((await f.request('/account/docs/' + privateDoc, 'GET', a.auth)).status).toBe(401);
    expect((await f.request(a.path + '/revoke', 'POST', a.auth, scope(a.head, f.original.id))).status).toBe(404);
    expect((await f.request(a.path + '/reissue', 'POST', a.auth, {})).status).toBe(404);
    expect((await f.request(a.path, 'POST', a.auth, {})).status).toBe(404);
    expect((await f.request(a.path + '/revoke', 'POST', f.other, scope(a.head, f.original.id))).status).toBe(404);
    expect((await f.request(a.path + '?secret=not-a-token', 'GET', a.auth)).status).toBe(400);
    const owner = await f.request(a.path, 'GET', f.owner);
    expect(owner.body.wrappedKey).toEqual(a.grant.value.wrappedKey);
    expect(owner.body.originalId).toBe(f.original.id);
    const guest = await f.request(a.path, 'GET', a.auth);
    expect(guest.status).toBe(200);
    expect(guest.headers.get('Cache-Control')).toBe('no-store');
    expect(guest.body).not.toHaveProperty('wrappedKey');
    expect(guest.body).not.toHaveProperty('originalId');
    expect(guest.body).not.toHaveProperty('fingerprint');
    expect(guest.body).not.toHaveProperty('tokenHash');
    expect(guest.body).not.toHaveProperty('owner_id');
    expect(guest.body).not.toHaveProperty('object_key');
    expect(guest.body).not.toHaveProperty('content');
    const data = await f.request(a.path + '/content?' + params(a.head), 'GET', a.auth);
    expect(data.status).toBe(200);
    expect(data.body.content).toEqual(a.encrypted.content);
    expect(data.body.head).not.toHaveProperty('wrappedKey');
    expect(data.body.head).not.toHaveProperty('originalId');
    expect(data.body.head).not.toHaveProperty('fingerprint');
    expect(f.d1.db.prepare('SELECT * FROM account_docs').all()).toEqual(before);
  });

  test('controlled identical rollback closes every live route, and singleton reprovision cannot bless old grants or claims', async () => {
    const f = await fixture(), a = await f.create('edit', undefined, INITIAL + 10_800_000);
    const saved = await f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() });
    expect(saved.status).toBe(200);
    const head = saved.body as Head, newMarker = 'b'.repeat(32);
    const readTables = () => Object.fromEntries(['live_share_incarnation', 'live_share_docs', 'live_share_commits', 'live_share_tokens', 'live_share_versions', 'live_share_orphans'].map(name => [name, f.d1.db.prepare('SELECT * FROM ' + name).all()]));
    const oldClaim = 'live/' + ID() + '/' + ID();
    f.d1.db.prepare("INSERT INTO live_share_orphans(object_key,incarnation,owner_id,state,since) VALUES (?,?,?,'discard',0)").run(oldClaim, TEST_LIVE_INCARNATION, 'user_a');
    await f.r2.put(oldClaim, new Uint8Array([9]));
    const backup = readTables(), backupObjects = new Map(f.r2.objects);
    const row = backup.live_share_docs[0]!;
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, scope(head, f.original.id))).status).toBe(200);
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(404);
    // Synthetic identical restore: reinsert the old token via its normal
    // trigger after removing just its retained ledger row, restoring every
    // live table and R2 object byte-for-byte (no real backup/restore invoked).
    f.d1.db.prepare('DELETE FROM live_share_tokens WHERE token_hash=?').run(row.token_hash as string);
    f.d1.db.prepare('UPDATE live_share_docs SET token_hash=?,role=?,expires_at=?,updated_at=? WHERE id=?').run(row.token_hash as string, row.role as string, row.expires_at as number, row.updated_at as number, a.doc);
    expect(readTables()).toEqual(backup);
    expect(f.r2.objects).toEqual(backupObjects);
    // Same-config rollback is indistinguishable, explicitly NOT protected.
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(200);
    f.deps.liveShare = new LiveShareStore(f.d1, f.r2, ID, newMarker);
    const attempts: Array<[string,string,string,unknown?]> = [
      [a.path, 'GET', a.auth], [a.path + '/content?' + params(head), 'GET', a.auth],
      [a.path, 'GET', f.owner], [a.path + '/history', 'GET', f.owner],
      [a.path + '/history?' + params(a.head), 'GET', f.owner], ['/live/by-original/' + f.original.id, 'GET', f.owner],
      [a.path, 'PUT', a.auth, { ...fields(head), ...next() }], [a.path, 'PUT', f.owner, { ...fields(head), ...next() }],
      [a.path + '/revoke', 'POST', f.owner, scope(head,f.original.id)], [a.path + '/reissue', 'POST', f.owner, {}],
      ['/live/' + ID(), 'POST', f.owner, {}], ['/live/' + ID() + '/continue', 'POST', f.owner, {}],
    ];
    const limiterCalls: string[] = [];
    f.deps.limiter = { allow: async (_kind,key) => { limiterCalls.push(key); return true; } };
    for(const [path,method,auth,body] of attempts) expect(await f.request(path,method,auth,body)).toMatchObject({ status:503, body:{error:'live_unavailable'} });
    expect(limiterCalls).toHaveLength(attempts.length);
    expect(limiterCalls.every(key => key.startsWith('live-guest-ip:') || key.startsWith('live-owner-ingress:'))).toBe(true); // preauth only; no grant or owner work
    expect((await f.request(a.path, 'GET', 'garbage')).status).toBe(503);
    const saveBack = { wrappedKey: wrap(), sealedTitle: wrap(), content: cipher(),
      liveSaveBack: { id:a.doc,...fields(head),grantPresent:true,fingerprint:f.original.fingerprint } };
    const savePath='/account/docs/'+f.original.id+'?base=1&key='+KEY_ID+'&keepDeleted=1';
    expect((await f.request(savePath, 'PUT', f.owner, saveBack)).status).toBe(503);
    expect(await f.deps.liveShare.sweep(f.now(),0,10)).toBe(0);
    expect(readTables()).toEqual(backup); expect(f.r2.objects).toEqual(backupObjects);
    // This is an explicit TEST fixture action, not an application repair.
    f.d1.db.prepare('UPDATE live_share_incarnation SET incarnation=? WHERE singleton=1').run(newMarker);
    for (const [path,method,auth,body] of attempts.slice(0,10)) {
      const answer=await f.request(path,method,auth,body);
      if(path.includes('/by-original/')) expect(answer.body.copies).toEqual([]);
      else expect(answer.status).toBe(404);
    }
    expect((await f.request(savePath,'PUT',f.owner,saveBack)).status).toBe(409);
    expect(await f.deps.liveShare.sweep(f.now(),0,10)).toBe(0);
    expect(f.r2.objects).toEqual(backupObjects);
    expect(f.d1.db.prepare('SELECT * FROM live_share_docs WHERE id=?').get(a.doc)).toEqual(row);
    expect(()=>f.d1.db.prepare('UPDATE live_share_docs SET incarnation=? WHERE id=?').run(newMarker,a.doc)).toThrow('immutable live incarnation');
    const fresh = await f.create();
    expect((await f.request(fresh.path,'GET',fresh.auth)).status).toBe(200);
    expect((await f.request('/live/by-original/'+f.original.id,'GET',f.owner)).body.copies).toMatchObject([{id:fresh.doc}]);
    expect((await f.request(a.path,'GET',a.auth)).status).toBe(404);
    // Ordinary private operations still work and carry no live incarnation.
    expect((await f.request('/account/docs/'+f.original.id,'GET',f.owner)).body.revision).toBe(1);
    expect((await f.request(savePath,'PUT',f.owner,{wrappedKey:wrap(),sealedTitle:wrap(),content:cipher()})).status).toBe(200);
  });

  test('missing/invalid singleton or marker fails closed; old in-flight CAS cannot commit after marker changes', async () => {
    const f = await fixture(), a = await f.create('edit', undefined, INITIAL + 10_800_000), marker = 'b'.repeat(32);
    for(const missing of ['', 'invalid', marker]) {
      f.deps.liveShare = new LiveShareStore(f.d1,f.r2,ID,missing);
      expect((await f.request(a.path,'GET',a.auth)).status).toBe(503);
    }
    f.deps.liveShare = new LiveShareStore(f.d1,f.r2,ID,TEST_LIVE_INCARNATION);
    f.d1.db.exec('DELETE FROM live_share_incarnation');
    expect((await f.request(a.path,'GET',f.owner)).status).toBe(503);
    expect((await f.request('/account/docs/'+f.original.id,'GET',f.owner)).status).toBe(200);
    f.d1.db.prepare('INSERT INTO live_share_incarnation(singleton,incarnation) VALUES(1,?)').run(TEST_LIVE_INCARNATION);
    const arrived=deferred(), release=deferred(), put=f.r2.put.bind(f.r2);
    f.r2.put=async(key,value)=>{arrived.resolve();await release.promise;await put(key,value);};
    const pending=f.request(a.path,'PUT',a.auth,{...fields(a.head),...next()});
    await arrived.promise;
    f.d1.db.prepare('UPDATE live_share_incarnation SET incarnation=?').run(marker);
    release.resolve(); expect((await pending).status).toBe(404);
    expect(f.d1.db.prepare('SELECT revision FROM live_share_docs WHERE id=?').get(a.doc)?.revision).toBe(1);
    expect(f.d1.db.prepare('SELECT state,incarnation FROM live_share_orphans').get()).toEqual({state:'discard',incarnation:TEST_LIVE_INCARNATION});
    const newer=new LiveShareStore(f.d1,f.r2,ID,marker);
    expect(await newer.sweep(f.now(),0,10)).toBe(0);
    expect(await f.deps.liveShare.sweep(f.now(),0,10)).toBe(0);
  });

  test('creation requires exact owned original; binding cannot be switched and races fail atomically', async () => {
    const f = await fixture();
    const data = { generation: ID(), ...(await f.grant()).value, ...next() };
    expect((await f.request('/live/' + ID(), 'POST', f.owner, data)).status).toBe(400);
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { ...data, original: { ...f.original, fingerprint: '1'.repeat(64) } })).status).toBe(409);
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { ...data, original: { ...f.original, revision: 2 } })).status).toBe(409);
    const otherId = ID();
    expect((await f.request('/account/keys/recovery-code?base=0', 'PUT', f.other, { wrapped: { method: 'recovery-code', ...wrap() }, keyId: KEY_ID })).status).toBe(200);
    expect((await f.request('/account/docs/' + otherId + '?base=0&key=' + KEY_ID, 'PUT', f.other, { wrappedKey: wrap(), sealedTitle: wrap(), content: cipher() })).status).toBe(200);
    const other = await f.request('/account/docs/' + otherId, 'GET', f.other);
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { ...data, original: { id: otherId, revision: 1, fingerprint: other.body.fingerprint } })).status).toBe(409);

    const a = await f.create();
    expect(() => f.d1.db.prepare('UPDATE live_share_docs SET original_id = ? WHERE id = ?').run(otherId, a.doc)).toThrow('immutable original');
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, scope(a.head, f.original.id))).status).toBe(200);
    expect((await f.request(a.path + '/reissue', 'POST', f.owner, { ...fields(a.head), ...(await f.grant()).value, ...next(), original: f.original })).status).toBe(400);
    expect((await f.request(a.path, 'GET', f.owner)).body.originalId).toBe(f.original.id);

    const put = f.r2.put.bind(f.r2);
    let once = true;
    f.r2.put = async (key, bytes) => {
      if (once && key.startsWith('live/')) {
        once = false;
        expect((await f.request('/account/docs/' + f.original.id + '?base=1&key=' + KEY_ID, 'PUT', f.owner, { wrappedKey: wrap(), sealedTitle: wrap(), content: cipher() })).status).toBe(200);
      }
      await put(key, bytes);
    };
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { ...data, original: f.original })).status).toBe(409);
    expect(f.liveObjects()).toBe(1);
  });

  test('view-only cannot write; owner can save, explicit revoke disables all link copies; fresh grant, key and epoch required', async () => {
    const f = await fixture();
    const a = await f.create('view');
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() })).status).toBe(403);
    const saved = await f.request(a.path, 'PUT', f.owner, { ...fields(a.head), ...next() });
    expect(saved.status).toBe(200);
    const h = saved.body as Head;
    expect(h.revision).toBe(2);
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, scope(a.head, f.original.id)))).toMatchObject({ status: 200, body: { revision: h.revision, commitId: h.commitId, role: null } });
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(404);
    expect((await f.request(a.path + '/content?' + params(h), 'GET', a.auth)).status).toBe(404);
    expect((await f.request(a.path + '/content?' + params(h), 'GET', f.owner)).status).toBe(200);
    expect((await f.request(a.path, 'PUT', f.owner, { ...fields(h), ...next() })).status).toBe(409);
    // The revoked token may not be reused in another epoch OR another document.
    const reused = await f.grant('edit', a.token);
    expect((await f.request(a.path + '/reissue', 'POST', f.owner, { ...fields(h), ...reused.value, ...next() })).status).toBe(409);
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { generation: ID(), original: f.original, ...reused.value, ...next() })).status).toBe(409);
    const fresh = await f.grant();
    expect((await f.request(a.path + '/reissue', 'POST', f.owner, { ...fields(h), ...fresh.value, wrappedKey: a.grant.value.wrappedKey, ...next() })).status).toBe(409);
    const issued = await f.request(a.path + '/reissue', 'POST', f.owner, { ...fields(h), ...fresh.value, ...next() });
    expect(issued.status).toBe(200);
    expect(issued.body.originalId).toBe(f.original.id);
    const updated = issued.body as Head;
    expect(updated).toMatchObject({ generation: h.generation, revision: 3, epoch: 2 });
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(404);
    expect((await f.request(a.path, 'GET', 'Live ' + fresh.token)).status).toBe(200);
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, scope(a.head, f.original.id))).status).toBe(409);
    expect((await f.request(a.path, 'GET', 'Live ' + fresh.token)).status).toBe(200);
    expect((await f.request(a.path + '/reissue', 'POST', f.owner, { ...fields(updated), ...(await f.grant()).value, ...next() })).status).toBe(409);
    expect(f.d1.db.prepare('SELECT COUNT(*) AS count FROM live_share_tokens').get()?.count).toBe(2);
  });

  test('same-base concurrent saves choose exactly one winner; historical commit ID and wrong generation/epoch refused', async () => {
    const f = await fixture(), a = await f.create();
    const new1 = next(), new2 = next();
    const results = await Promise.all([new1, new2].map((n) => f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...n })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.find((r) => r.status === 200)!.body as Head;
    const data = await f.request(a.path + '/content?' + params(winner), 'GET', a.auth);
    expect(data.body.content).toEqual(winner.commitId === new1.nextCommitId ? new1.content : new2.content);
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(winner), ...next(), nextCommitId: a.head.commitId })).status).toBe(409);
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(winner), generation: ID(), ...next() })).status).toBe(409);
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(winner), epoch: 2, ...next() })).status).toBe(409);
    expect((await f.request(a.path + '/content?' + params(a.head), 'GET', a.auth)).status).toBe(409);
    expect(f.liveObjects()).toBe(2); // previous accepted revision and current head
    expect(f.d1.db.prepare('SELECT COUNT(*) AS count FROM live_share_orphans').get()?.count).toBe(0);
  });

  test('owner authorization CAS cannot starve behind fast writers and keeps every accepted revision', async () => {
    const f = await fixture(), a = await f.create(), store = f.deps.liveShare!;
    const expected = scope(a.head, f.original.id);
    expect((await f.request(a.path + '/revoke', 'POST', f.other, expected)).status).toBe(404);
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, { ...expected, originalId: ID() })).status).toBe(409);
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, { ...expected, generation: ID() })).status).toBe(409);
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, fields(a.head))).status).toBe(400);
    const revoke = store.revoke.bind(store), entered = deferred(), release = deferred();
    store.revoke = async (...args) => { entered.resolve(); await release.promise; return revoke(...args); };
    const closing = f.request(a.path + '/revoke', 'POST', f.owner, expected);
    await entered.promise;
    let latest = a.head, finalContent = a.encrypted.content;
    for (let i = 0; i < 5; i++) {
      const data = next(), save = await f.request(a.path, 'PUT', a.auth, { ...fields(latest), ...data });
      expect(save.status).toBe(200); latest = save.body as Head; finalContent = data.content;
    }
    // A sixth writer already started R2 upload; it must never commit after revoke.
    const originalPut = f.r2.put.bind(f.r2), arrived = deferred(), finish = deferred();
    f.r2.put = async (key, value) => { arrived.resolve(); await finish.promise; await originalPut(key, value); };
    const late = f.request(a.path, 'PUT', a.auth, { ...fields(latest), ...next() });
    await arrived.promise; release.resolve();
    expect(await closing).toMatchObject({ status: 200, body: { ...fields(latest), role: null, grantPresent: false } });
    finish.resolve(); expect((await late).status).toBe(404);
    expect((await f.request(a.path + '/content?' + params(latest), 'GET', f.owner)).body.content).toEqual(finalContent);
    const history = await f.request(a.path + '/history', 'GET', f.owner);
    expect((history.body.versions as Head[]).map(v => v.revision)).toEqual([5, 4, 3, 2, 1]);
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(404);
    expect(f.liveObjects()).toBe(6);
    expect(f.d1.db.prepare('SELECT COUNT(*) AS count FROM live_share_orphans').get()?.count).toBe(0);
  });

  test('delayed old epoch revocation loses to a concurrent reissue and does not revoke new grant', async () => {
    const f = await fixture(), a = await f.create('edit', undefined, f.now() + 10), store = f.deps.liveShare!;
    const revoke = store.revoke.bind(store), entered = deferred(), release = deferred();
    store.revoke = async (...args) => { entered.resolve(); await release.promise; return revoke(...args); };
    const stale = f.request(a.path + '/revoke', 'POST', f.owner, scope(a.head, f.original.id));
    await entered.promise; f.advance(10);
    const fresh = await f.grant();
    const issued = await f.request(a.path + '/reissue', 'POST', f.owner, { ...fields(a.head), ...fresh.value, ...next() });
    expect(issued.status).toBe(200);
    release.resolve(); expect((await stale).status).toBe(409);
    expect((await f.request(a.path, 'GET', 'Live ' + fresh.token)).body).toMatchObject({ epoch: 2, role: 'edit' });
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(404);
  });

  test('revocation fences an upload already in progress; expiry is checked again at commit time', async () => {
    const f = await fixture(), a = await f.create();
    const originalPut = f.r2.put.bind(f.r2);
    let arrived = deferred(), release = deferred();
    f.r2.put = async (key, value) => {
      arrived.resolve();
      await release.promise;
      await originalPut(key, value);
    };
    const pending = f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() });
    await arrived.promise;
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, scope(a.head, f.original.id))).status).toBe(200);
    release.resolve();
    expect((await pending).status).toBe(404);
    expect(f.liveObjects()).toBe(1);
    f.r2.put = originalPut;
    const b = await f.create('edit', undefined, f.now() + 10);
    arrived = deferred(); release = deferred();
    f.r2.put = async (key, value) => { arrived.resolve(); await release.promise; await originalPut(key, value); };
    const late = f.request(b.path, 'PUT', b.auth, { ...fields(b.head), ...next() });
    await arrived.promise;
    f.advance(10);
    release.resolve();
    expect((await late).status).toBe(404);
    expect((await f.request(b.path, 'GET', b.auth)).status).toBe(404);
    expect(f.liveObjects()).toBe(2);
  });

  test('revocation fences a content response still waiting on R2', async () => {
    const f = await fixture(), a = await f.create();
    const originalGet = f.r2.get.bind(f.r2), arrived = deferred(), release = deferred();
    f.r2.get = async (key) => {
      const value = await originalGet(key);
      arrived.resolve();
      await release.promise;
      return value;
    };
    const pending = f.request(a.path + '/content?' + params(a.head), 'GET', a.auth);
    await arrived.promise;
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, scope(a.head, f.original.id))).status).toBe(200);
    release.resolve();
    expect((await pending).status).toBe(404);
  });

  test('a fenced upload cannot become live after its delayed R2 write; failed deletion can be swept', async () => {
    const f = await fixture(), a = await f.create('edit', undefined, INITIAL + 7_200_000);
    const originalPut = f.r2.put.bind(f.r2);
    const arrived = deferred(), release = deferred();
    f.r2.put = async (key, value) => { arrived.resolve(); await release.promise; await originalPut(key, value); };
    const pending = f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() });
    await arrived.promise;
    f.advance(3_600_001);
    expect(await f.deps.liveShare!.sweep(f.now(), 3_600_000, 10)).toBe(1);
    expect(f.d1.db.prepare('SELECT state FROM live_share_orphans').get()?.state).toBe('fenced');
    // Exact review regression: the first deletion succeeded *before* the delayed put, then
    // the deletion after the put fails. A durable discard must still track that R2 object.
    const originalDelete = f.r2.delete.bind(f.r2);
    f.r2.delete = async () => { throw new Error('synthetic failure'); };
    release.resolve();
    expect((await pending).status).toBe(409);
    expect(f.liveObjects()).toBe(2);
    const orphan = f.d1.db.prepare('SELECT object_key, state FROM live_share_orphans').get();
    expect(orphan?.state).toBe('discard');
    expect(f.r2.objects.has(orphan?.object_key as string)).toBe(true);
    const restarted = new LiveShareStore(f.d1, f.r2, ID, TEST_LIVE_INCARNATION);
    f.r2.delete = originalDelete;
    expect(await restarted.sweep(f.now(), 0, 10)).toBe(0);
    f.advance(LIVE_SWEEP_RETRY_MS);
    expect(await restarted.sweep(f.now(), 0, 10)).toBe(1);
    expect(f.liveObjects()).toBe(1);
    expect(f.d1.db.prepare('SELECT COUNT(*) AS count FROM live_share_orphans').get()?.count).toBe(0);
    expect((await f.request(a.path + '/content?' + params(a.head), 'GET', a.auth)).status).toBe(200);
    f.r2.put = originalPut;
    // The previous head is now retained. Fill the same-day history to its newest-10 cap,
    // then the next successful save prunes the oldest version while preserving the head.
    let head = a.head;
    for (let i = 0; i < 10; i++) {
      const kept = await f.request(a.path, 'PUT', a.auth, { ...fields(head), ...next() });
      expect(kept.status).toBe(200);
      head = kept.body as Head;
    }
    expect(f.liveObjects()).toBe(11);
    f.r2.delete = async () => { throw new Error('synthetic failure'); };
    const saved = await f.request(a.path, 'PUT', a.auth, { ...fields(head), ...next() });
    expect(saved.status).toBe(200);
    expect(f.liveObjects()).toBe(12);
    expect(f.d1.db.prepare('SELECT COUNT(*) AS count FROM live_share_orphans').get()?.count).toBe(1);
    f.r2.delete = originalDelete;
    expect(await f.deps.liveShare!.sweep(f.now(), 0, 10)).toBe(0);
    f.advance(LIVE_SWEEP_RETRY_MS);
    expect(await f.deps.liveShare!.sweep(f.now(), 0, 10)).toBe(1);
    expect(f.liveObjects()).toBe(11);
    expect((await f.request(a.path + '/content?' + params(saved.body as Head), 'GET', a.auth)).status).toBe(200);
  });

  test('an unknown/failed put retains a fence across restart and later sweeps without deleting live content', async () => {
    const f = await fixture(), a = await f.create('edit', undefined, INITIAL + 10_800_000);
    const originalPut = f.r2.put.bind(f.r2), arrived = deferred(), release = deferred();
    f.r2.put = async (key, value) => {
      arrived.resolve(); await release.promise; await originalPut(key, value);
      throw new Error('ambiguous synthetic R2 failure');
    };
    const pending = f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() });
    await arrived.promise;
    f.advance(3_600_001);
    expect(await f.deps.liveShare!.sweep(f.now(), 3_600_000, 10)).toBe(1);
    release.resolve();
    expect((await pending).status).toBe(503);
    expect(f.liveObjects()).toBe(2);
    // An uncertain put must not let the sweep remove its durable fence.
    expect(f.d1.db.prepare('SELECT state FROM live_share_orphans').get()?.state).toBe('fenced');
    const restarted = new LiveShareStore(f.d1, f.r2, ID, TEST_LIVE_INCARNATION);
    f.advance(3_600_001);
    expect(await restarted.sweep(f.now(), 3_600_000, 10)).toBe(1);
    expect(f.liveObjects()).toBe(1);
    expect(f.d1.db.prepare('SELECT state FROM live_share_orphans').get()?.state).toBe('fenced');
    expect((await f.request(a.path + '/content?' + params(a.head), 'GET', a.auth)).status).toBe(200);
  });

  test('outstanding upload claims are bounded atomically across arbitrary create IDs and never aged out unsafely', async () => {
    const f = await fixture();
    const count = () => f.d1.db.prepare('SELECT COUNT(*) AS count FROM live_share_orphans').get()?.count;
    const seed = f.d1.db.prepare(`INSERT INTO live_share_orphans(object_key, incarnation, owner_id, state, since) VALUES (?, '${TEST_LIVE_INCARNATION}', 'user_a', 'fenced', ?)`);
    for (let i = 0; i < LIVE_MAX_UPLOAD_CLAIMS - 1; i++) seed.run('live/fenced/' + i, INITIAL);
    const originalPut = f.r2.put.bind(f.r2), arrived = deferred(), release = deferred();
    f.r2.put = async (key, value) => { arrived.resolve(); await release.promise; await originalPut(key, value); };
    const a = f.request('/live/' + ID(), 'POST', f.owner, { generation: ID(), original: f.original, ...(await f.grant()).value, ...next() });
    await arrived.promise;
    expect(count()).toBe(LIVE_MAX_UPLOAD_CLAIMS);
    const b = await f.request('/live/' + ID(), 'POST', f.owner, { generation: ID(), original: f.original, ...(await f.grant()).value, ...next() });
    expect(b.status).toBe(503);
    expect(count()).toBe(LIVE_MAX_UPLOAD_CLAIMS);
    release.resolve();
    expect((await a).status).toBe(201);
    expect(count()).toBe(LIVE_MAX_UPLOAD_CLAIMS - 1);
    expect(f.liveObjects()).toBe(1);
    f.advance(3_600_001);
    expect(await f.deps.liveShare!.sweep(f.now(), 3_600_000, LIVE_MAX_UPLOAD_CLAIMS)).toBe(LIVE_MAX_UPLOAD_CLAIMS - 1);
    expect(count()).toBe(LIVE_MAX_UPLOAD_CLAIMS - 1); // no unsafe forgetting of unknown writers
    expect(f.liveObjects()).toBe(1); // live contents excluded from sweep
  });

  test('concurrent sweeps reserve each batch once, retain uncommittable writer fences and retry later settled claims', async () => {
    const f = await fixture(), a = await f.create('edit', undefined, INITIAL + 10_800_000);
    const saved = await f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() });
    expect(saved.status).toBe(200);
    const before = new Map(f.r2.objects);
    const seed = f.d1.db.prepare(`INSERT INTO live_share_orphans(object_key,incarnation,owner_id,state,since) VALUES (?,'${TEST_LIVE_INCARNATION}',?,?,?)`);
    const keys = Array.from({ length: 4 }, () => 'live/' + ID() + '/' + ID());
    for (const key of keys) { seed.run(key, 'user_a', 'discard', 0); await f.r2.put(key, new Uint8Array([1])); }
    const deleteOriginal = f.r2.delete.bind(f.r2), entered = deferred(), release = deferred();
    let first = true; const deleted: string[] = [];
    f.r2.delete = async value => {
      const batch = typeof value === 'string' ? [value] : value;
      deleted.push(...batch);
      if (first) { first = false; entered.resolve(); await release.promise; throw new Error('ambiguous delete'); }
      await deleteOriginal(value);
    };
    const firstSweep = f.deps.liveShare!.sweep(f.now(), 3_600_000, 2);
    await entered.promise;
    const restarted = new LiveShareStore(f.d1, f.r2, ID, TEST_LIVE_INCARNATION);
    expect(await restarted.sweep(f.now(), 3_600_000, 2)).toBe(2);
    expect(new Set(deleted).size).toBe(4);
    release.resolve(); expect(await firstSweep).toBe(0);
    expect(await restarted.sweep(f.now(), 3_600_000, 2)).toBe(0);
    f.advance(LIVE_SWEEP_RETRY_MS);
    expect(await restarted.sweep(f.now(), 3_600_000, 2)).toBe(2);
    expect(f.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_orphans').get()?.n).toBe(0);
    expect(f.r2.objects).toEqual(before);
  });

  test('scheduled live cleanup is opt-in, bounded with full existing backlog and preserves private/current/history/fresh claims', async () => {
    const f = await fixture(), a = await f.create('edit', undefined, INITIAL + 10_800_000);
    const saved = await f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() });
    expect(saved.status).toBe(200);
    const head = saved.body as Head;
    await f.request(a.path + '/revoke', 'POST', f.owner, scope(head, f.original.id));
    const baseline = new Map(f.r2.objects);
    const claim = f.d1.db.prepare(`INSERT INTO live_share_orphans(object_key,incarnation,owner_id,state,since) VALUES (?,'${TEST_LIVE_INCARNATION}',?,?,?)`);
    const wall = Date.now(), old = wall - 3_600_001, n = LIVE_CLEANUP_BATCH * LIVE_CLEANUP_ROUNDS + 13;
    const settled = Array.from({ length: n }, () => 'live/' + ID() + '/' + ID());
    for (let i = 0; i < n; i++) { claim.run(settled[i], 'owner_' + Math.floor(i / 50), 'discard', 0); await f.r2.put(settled[i], new Uint8Array([1])); }
    const pending = 'live/' + ID() + '/' + ID(), written = 'live/' + ID() + '/' + ID(), fresh = 'live/' + ID() + '/' + ID();
    claim.run(pending, 'user_a', 'pending', old); claim.run(written, 'user_b', 'written', old); claim.run(fresh, 'user_a', 'pending', wall);
    for (const key of [pending, written, fresh]) await f.r2.put(key, new Uint8Array([2]));
    // Simulated inconsistent/restored claims: never trust a claim alone if
    // a current/history/private reference exists, even under another owner.
    for (const key of baseline.keys()) claim.run(key, 'wrong_owner', 'discard', 0);
    const stray = 's/NOTLIVE'; claim.run(stray, 'user_a', 'discard', 0); await f.r2.put(stray, new Uint8Array([3]));
    const untracked = 'live/' + ID() + '/' + ID(); await f.r2.put(untracked, new Uint8Array([4]));
    // Ordinary scheduled work must retain its existing behavior and bounds.
    const addBlob = f.d1.db.prepare("INSERT INTO blobs(id,created_at,expires_at,size,delete_token_hash) VALUES (?,?,?,31,'x')");
    const addAccount = f.d1.db.prepare('INSERT INTO account_orphans(object_key,since) VALUES (?,?)');
    function backlog() {
      for (let i = 0; i < 5000; i++) addBlob.run('expired' + i, old, old);
      for (let i = 0; i < 2500; i++) addAccount.run('account/expired/' + i, old);
      for (let i = 0; i < 500; i++) addAccount.run('p/expired' + i + '.png#claim', old);
    }
    let queries = 0, liveQueries = 0;
    const counted: D1Like = { prepare(sql) { queries++; if (sql.includes('live_share_orphans')) liveQueries++; return f.d1.prepare(sql); } };
    const env: Env = { DB: counted, BLOBS: f.r2, LIVE_SHARE_INCARNATION: TEST_LIVE_INCARNATION };
    await worker.scheduled(undefined, env);
    expect(liveQueries).toBe(0);
    expect(settled.every(key => f.r2.objects.has(key))).toBe(true);
    backlog(); queries = liveQueries = 0;
    await worker.scheduled(undefined, { ...env, LIVE_SHARE_CLEANUP_ENABLED: '1' });
    expect(queries).toBe(50); expect(liveQueries).toBe(8);
    expect(settled.filter(key => !f.r2.objects.has(key))).toHaveLength(LIVE_CLEANUP_BATCH * LIVE_CLEANUP_ROUNDS);
    await worker.scheduled(undefined, { ...env, LIVE_SHARE_CLEANUP_ENABLED: '1' });
    expect(settled.every(key => !f.r2.objects.has(key))).toBe(true);
    expect(f.r2.objects.has(written)).toBe(false);
    expect(f.r2.objects.has(pending)).toBe(false);
    expect(f.d1.db.prepare('SELECT state FROM live_share_orphans WHERE object_key=?').get(pending)?.state).toBe('fenced');
    expect(f.d1.db.prepare('SELECT state FROM live_share_orphans WHERE object_key=?').get(fresh)?.state).toBe('pending');
    expect(f.r2.objects.has(fresh)).toBe(true);
    expect(f.r2.objects.has(stray)).toBe(true); expect(f.r2.objects.has(untracked)).toBe(true);
    for (const [key, bytes] of baseline) expect(f.r2.objects.get(key)).toEqual(bytes);
    expect((await f.request(a.path + '/content?' + params(head), 'GET', f.owner)).status).toBe(200);
    expect((await f.request(a.path + '/history?' + params(a.head), 'GET', f.owner)).status).toBe(200);
    expect((await f.request(a.path + '/history?' + params(a.head), 'GET', f.other)).status).toBe(404);
  });

  test('atomic retained snapshots match the ordinary retention policy at UTC day/count limits', async () => {
    const f = await fixture(), a = await f.create();
    let head = a.head, kept: { revision: number; savedAt: number; size: number }[] = [];
    const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);
    for (let i = 0; i < 48; i++) {
      const previous = f.d1.db.prepare('SELECT revision, saved_at AS savedAt, size FROM live_share_docs WHERE id = ?').get(a.doc) as typeof kept[number];
      const candidates = [previous, ...kept];
      const drop = new Set(versionsToDrop(candidates, utcDay));
      kept = candidates.filter(v => !drop.has(v));
      // Some saves on the same day; others rotate through expired grants/new key epochs.
      const daily = i % 9 !== 0;
      if (daily) f.advance(86_400_000);
      const response = daily
        ? await f.request(a.path + '/reissue', 'POST', f.owner, { ...fields(head), ...(await f.grant()).value, ...next() })
        : await f.request(a.path, 'PUT', f.owner, { ...fields(head), ...next() });
      expect(response.status).toBe(200);
      head = response.body as Head;
      expect(f.d1.db.prepare('SELECT revision, saved_at AS savedAt, size FROM live_share_versions WHERE doc_id = ? ORDER BY revision DESC').all(a.doc)).toEqual(kept);
      expect(f.liveObjects()).toBe(kept.length + 1);
    }
    expect(kept.length).toBe(VERSIONS_MAX);
    expect(() => f.d1.db.prepare('UPDATE live_share_versions SET size=1 WHERE doc_id=?').run(a.doc)).toThrow('immutable live version');
    expect((await f.request(a.path + '/content?' + params(head), 'GET', f.owner)).status).toBe(200);
  });

  test('sealed byte cap prunes previous objects atomically and never current content', async () => {
    const f = await fixture(), a = await f.create();
    let head = a.head;
    const big = { v: 1, iv: randomBytes(12).toString('base64url'), ct: randomBytes(1_500_000).toString('base64url') };
    // The old small snapshot and two ~2MB versions fit; adding another prunes old versions.
    for (let i = 0; i < 5; i++) {
      const saved = await f.request(a.path, 'PUT', f.owner, { ...fields(head), nextCommitId: ID(), content: big });
      expect(saved.status).toBe(200);
      head = saved.body as Head;
      const history = f.d1.db.prepare('SELECT COUNT(*) AS n, SUM(size) AS bytes FROM live_share_versions WHERE doc_id=?').get(a.doc)!;
      expect(Number(history.bytes)).toBeLessThanOrEqual(VERSIONS_MAX_BYTES);
      expect(f.liveObjects()).toBe(Number(history.n) + 1);
    }
    expect(f.liveObjects()).toBe(3);
    expect((await f.request(a.path + '/content?' + params(head), 'GET', f.owner)).status).toBe(200);
  });

  test('history is owner-only, exact, and pruning during R2 fetch denies the stale response', async () => {
    const f = await fixture(), a = await f.create();
    const path = a.path + '/history';
    expect((await f.request(path, 'GET', f.owner)).body.versions).toEqual([]);
    expect((await f.request(path, 'GET', a.auth)).status).toBe(404);
    let head = a.head;
    for (let i = 0; i < 10; i++) {
      const result = await f.request(a.path, 'PUT', a.auth, { ...fields(head), ...next() });
      expect(result.status).toBe(200);
      head = result.body as Head;
    }
    const list = (await f.request(path, 'GET', f.owner)).body.versions as Array<Head & Record<string, unknown>>;
    expect(list).toHaveLength(10);
    expect(list[9]).toMatchObject(fields(a.head));
    for (const version of list) {
      expect(version).not.toHaveProperty('originalId');
      expect(version).not.toHaveProperty('wrappedKey');
      expect(version).not.toHaveProperty('object_key');
    }
    const old = path + '?' + params(a.head);
    expect((await f.request(old, 'GET', a.auth)).status).toBe(404);
    expect((await f.request(old, 'GET', f.other)).status).toBe(404);
    expect((await f.request(path + '?' + params(head), 'GET', f.owner)).status).toBe(404);
    expect((await f.request(path + '?' + params({ ...a.head, commitId: ID() }), 'GET', f.owner)).status).toBe(404);
    expect((await f.request(old + '&token=secret', 'GET', f.owner)).status).toBe(400);
    const found = await f.request(old, 'GET', f.owner);
    expect(found.body.content).toEqual(a.encrypted.content);
    expect(found.body.head).toMatchObject({ originalId: f.original.id, wrappedKey: a.grant.value.wrappedKey });

    const originalGet = f.r2.get.bind(f.r2), arrived = deferred(), release = deferred();
    const snapshotKey = f.d1.db.prepare('SELECT object_key FROM live_share_versions WHERE doc_id=? AND revision=1').get(a.doc)?.object_key;
    f.r2.get = async key => {
      const value = await originalGet(key);
      if (key === snapshotKey) { arrived.resolve(); await release.promise; }
      return value;
    };
    const pending = f.request(old, 'GET', f.owner);
    await arrived.promise;
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(head), ...next() })).status).toBe(200);
    release.resolve();
    expect((await pending).status).toBe(404);
    expect((await f.request(old, 'GET', f.owner)).status).toBe(404);
    expect(f.liveObjects()).toBe(11);
  });

  test('a commit that could exceed the prune claim budget fails without changing the head or history', async () => {
    const f = await fixture(), a = await f.create();
    let head = a.head;
    for (let i = 0; i < 10; i++) {
      const result = await f.request(a.path, 'PUT', a.auth, { ...fields(head), ...next() });
      expect(result.status).toBe(200);
      head = result.body as Head;
    }
    const count = () => f.d1.db.prepare('SELECT COUNT(*) AS count FROM live_share_orphans').get()?.count;
    const seed = f.d1.db.prepare(`INSERT INTO live_share_orphans(object_key, incarnation, owner_id, state, since) VALUES (?, '${TEST_LIVE_INCARNATION}', 'user_a', 'fenced', ?)`);
    for (let i = 0; i < LIVE_MAX_UPLOAD_CLAIMS - 9; i++) seed.run('live/fenced/' + i, INITIAL);
    const history = (await f.request(a.path + '/history', 'GET', f.owner)).body;
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(head), ...next() })).status).toBe(409);
    expect(count()).toBe(LIVE_MAX_UPLOAD_CLAIMS - 9);
    expect((await f.request(a.path, 'GET', f.owner)).body).toMatchObject(fields(head));
    expect((await f.request(a.path + '/history', 'GET', f.owner)).body).toEqual(history);
    expect(f.liveObjects()).toBe(11);
  });

  test('two concurrent owners edits at the prune budget cannot overbook durable claims', async () => {
    const f = await fixture(), a = await f.create(), b = await f.create();
    let headA = a.head, headB = b.head;
    for (let i = 0; i < 10; i++) {
      const ra = await f.request(a.path, 'PUT', a.auth, { ...fields(headA), ...next() });
      const rb = await f.request(b.path, 'PUT', b.auth, { ...fields(headB), ...next() });
      expect(ra.status).toBe(200); expect(rb.status).toBe(200);
      headA = ra.body as Head; headB = rb.body as Head;
    }
    const seed = f.d1.db.prepare(`INSERT INTO live_share_orphans(object_key, incarnation, owner_id, state, since) VALUES (?, '${TEST_LIVE_INCARNATION}', 'user_a', 'fenced', ?)`);
    for (let i = 0; i < LIVE_MAX_UPLOAD_CLAIMS - 10; i++) seed.run('live/fenced/' + i, INITIAL);
    const count = () => Number(f.d1.db.prepare('SELECT COUNT(*) AS count FROM live_share_orphans').get()?.count);
    const originalPut = f.r2.put.bind(f.r2), arrivedA = deferred(), arrivedB = deferred(), releaseA = deferred(), releaseB = deferred();
    f.r2.put = async (key, bytes) => {
      if (key.startsWith('live/' + a.doc + '/')) { arrivedA.resolve(); await releaseA.promise; }
      if (key.startsWith('live/' + b.doc + '/')) { arrivedB.resolve(); await releaseB.promise; }
      await originalPut(key, bytes);
    };
    const pendingA = f.request(a.path, 'PUT', a.auth, { ...fields(headA), ...next() });
    const pendingB = f.request(b.path, 'PUT', b.auth, { ...fields(headB), ...next() });
    await Promise.all([arrivedA.promise, arrivedB.promise]);
    expect(count()).toBe(LIVE_MAX_UPLOAD_CLAIMS - 8);
    releaseA.resolve();
    expect((await pendingA).status).toBe(409);
    expect(count()).toBe(LIVE_MAX_UPLOAD_CLAIMS - 9);
    releaseB.resolve();
    expect((await pendingB).status).toBe(200);
    expect(count()).toBe(LIVE_MAX_UPLOAD_CLAIMS - 10);
    expect(f.liveObjects()).toBe(22);
    expect((await f.request(a.path, 'GET', f.owner)).body).toMatchObject(fields(headA));
    expect((await f.request(b.path + '/history', 'GET', f.owner)).body.versions).toHaveLength(10);
  });

  test('a failed history transaction cannot acknowledge or replace the live head', async () => {
    const f = await fixture(), a = await f.create();
    f.d1.db.exec("CREATE TRIGGER synthetic_history_failure BEFORE INSERT ON live_share_versions BEGIN SELECT RAISE(ABORT, 'synthetic history failure'); END");
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() })).status).toBe(503);
    expect((await f.request(a.path, 'GET', f.owner)).body).toMatchObject(fields(a.head));
    expect((await f.request(a.path + '/history', 'GET', f.owner)).body.versions).toEqual([]);
    expect((await f.request(a.path + '/content?' + params(a.head), 'GET', f.owner)).body.content).toEqual(a.encrypted.content);
    expect(f.d1.db.prepare('SELECT state FROM live_share_orphans').get()?.state).toBe('written');
    f.advance(3_600_001);
    expect(await f.deps.liveShare!.sweep(f.now(), 3_600_000, 10)).toBe(1);
    expect(f.liveObjects()).toBe(1);
  });

  test('uses existing account and IP read/upload rate gates without using document secrets as keys', async () => {
    const f = await fixture(), a = await f.create();
    const seen: Array<[string, string]> = [];
    f.deps.limiter = { allow: async (kind, key) => { seen.push([kind, key]); return false; } };
    expect((await f.request(a.path, 'GET', a.auth, undefined, { 'CF-Connecting-IP': '192.0.2.1' })).status).toBe(429);
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() }, { 'CF-Connecting-IP': '192.0.2.1' })).status).toBe(429);
    expect((await f.request(a.path, 'GET', f.owner)).status).toBe(429);
    expect(seen).toEqual([['live-head', 'live-guest-ip:head:192.0.2.1'], ['upload', 'live-guest-ip:other:192.0.2.1'], ['account', 'live-owner-ingress:inspect:unknown']]);
  });

  test('per-minute live lanes isolate owner inspection/revoke and bound one grant across IPs', async () => {
    const f = await fixture(), a = await f.create('edit', undefined, INITIAL + 600_000);
    const counters = new Map<string, number>(), limits = { read: 120, upload: 10, account: 60, 'live-head': 240 };
    f.deps.limiter = { allow: async (kind, key) => {
      const bucket = kind + ':' + key;
      const n = (counters.get(bucket) ?? 0) + 1; counters.set(bucket, n);
      expect(key).not.toContain(a.token);
      return n <= limits[kind];
    } };
    // Two owner and six guest windows sharing the same IP and capability,
    // sixty seconds at thirty head checks/window. Head and content lanes
    // remain separate even for a simultaneous changed-head burst.
    const ip = { 'CF-Connecting-IP': '192.0.2.1' };
    for (let tick = 0; tick < 30; tick++) {
      const heads = await Promise.all([
        ...Array.from({ length: 2 }, () => f.request(a.path + '?poll=1', 'GET', f.owner)),
        ...Array.from({ length: 6 }, () => f.request(a.path, 'GET', a.auth, undefined, ip)),
      ]);
      expect(heads.every(r => r.status === 200)).toBe(true);
    }
    const changed = await Promise.all([
      ...Array.from({ length: 2 }, () => f.request(a.path + '/content?' + params(a.head), 'GET', f.owner)),
      ...Array.from({ length: 6 }, () => f.request(a.path + '/content?' + params(a.head), 'GET', a.auth, undefined, ip)),
    ]);
    expect(changed.every(r => r.status === 200)).toBe(true);
    // Six at 2s leaves sixty extra requests. Two more full windows fit,
    // the 241st grant request is denied even across a different IP.
    for (let i = 0; i < 60; i++) expect((await f.request(a.path, 'GET', a.auth, undefined, ip)).status).toBe(200);
    expect((await f.request(a.path, 'GET', a.auth, undefined, { 'CF-Connecting-IP': '192.0.2.2' })).status).toBe(429);
    expect((await f.request(a.path, 'GET', a.auth, undefined, ip)).status).toBe(429);
    // A different IP/token cannot consume this grant's lane; an invalid token
    // is answered as not found, not privileged metadata.
    expect((await f.request(a.path, 'GET', 'Live ' + TOKEN(), undefined, { 'CF-Connecting-IP': '192.0.2.3' })).status).toBe(404);
    for (let i = 0; i < 60; i++) expect((await f.request(a.path + '?poll=1', 'GET', f.owner)).status).toBe(200);
    expect((await f.request(a.path + '?poll=1', 'GET', f.owner)).status).toBe(429);
    expect((await f.request(a.path, 'GET', f.owner)).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await f.request(a.path, 'PUT', f.owner, {})).status).toBe(400);
    expect((await f.request(a.path, 'PUT', f.owner, {})).status).toBe(429);
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, scope(a.head, f.original.id))).status).toBe(200);
    // Reset the simulated minute: reauthorization still denies the old grant.
    counters.clear();
    expect((await f.request(a.path, 'GET', a.auth, undefined, ip)).status).toBe(404);
    expect((await f.request(a.path + '?poll=1', 'GET', a.auth, undefined, ip)).status).toBe(400);
  });

  test('cap continuation preserves final accepted head/history, requires revoked exact source, one fresh successor and no old grant reuse', async () => {
    const f = await fixture(), a = await f.create();
    f.d1.db.prepare('UPDATE live_share_docs SET revision = ? WHERE id = ?').run(LIVE_MAX_REVISION - 1, a.doc);
    const near = { ...a.head, revision: LIVE_MAX_REVISION - 1 }, finalData = next();
    const saved = await f.request(a.path, 'PUT', a.auth, { ...fields(near), ...finalData });
    expect(saved.status).toBe(200);
    const cap = saved.body as Head;
    expect(cap.revision).toBe(LIVE_MAX_REVISION);
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(cap), ...next() })).body.error).toBe('revision_limit');
    const source = { ...fields(cap), id: a.doc, originalId: f.original.id };
    const fresh = await f.grant('view'), fresh2 = await f.grant('edit');
    const target = ID(), target2 = ID(), data = { generation: ID(), source, ...fresh.value, ...next() };
    expect((await f.request('/live/' + target + '/continue', 'POST', a.auth, data)).status).toBe(404);
    expect((await f.request('/live/' + target + '/continue', 'POST', f.other, data)).status).toBe(409);
    expect((await f.request('/live/' + target + '/continue', 'POST', f.owner, data)).body.error).toBe('cannot_continue'); // still active
    expect((await f.request(a.path + '/revoke', 'POST', f.owner, scope(cap, f.original.id))).status).toBe(200);
    expect((await f.request(a.path + '/reissue', 'POST', f.owner, { ...fields(cap), ...fresh.value, ...next() })).body.error).toBe('revision_limit');
    expect((await f.request('/live/' + target + '/continue', 'POST', f.owner, { ...data, source: { ...source, commitId: ID() } })).status).toBe(409);
    expect((await f.request('/live/' + target + '/continue', 'POST', f.owner, { ...data, source: { ...source, originalId: ID() } })).status).toBe(409);
    expect((await f.request('/live/' + target + '/continue', 'POST', f.owner, { ...data, tokenHash: a.grant.value.tokenHash })).status).toBe(409);
    const results = await Promise.all([
      f.request('/live/' + target + '/continue', 'POST', f.owner, data),
      f.request('/live/' + target2 + '/continue', 'POST', f.owner, { generation: ID(), source, ...fresh2.value, ...next() }),
    ]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const successor = results.find(r => r.status === 201)!.body;
    expect(successor).toMatchObject({ revision: 1, epoch: 1, originalId: f.original.id, continuedFrom: a.doc });
    expect((await f.request(a.path + '/content?' + params(cap), 'GET', f.owner)).body.content).toEqual(finalData.content);
    expect((await f.request(a.path + '/history', 'GET', f.owner)).body.versions).toMatchObject([{ revision: LIVE_MAX_REVISION - 1 }]);
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(404);
    const list = (await f.request('/live/by-original/' + f.original.id, 'GET', f.owner)).body.copies as { id: string; continuedFrom: string | null; continuedTo: string | null }[];
    expect(list.find(c => c.id === a.doc)?.continuedTo).toBe(successor.id);
    expect(list.find(c => c.id === successor.id)?.continuedFrom).toBe(a.doc);
    expect(f.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n).toBe(2);
    expect(f.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_orphans').get()?.n).toBe(0);
  });

  test('two different cap continuations racing for the final account slot cannot exceed quota', async () => {
    const f = await fixture(), sources = [await f.create(), await f.create()];
    for (let i = 2; i < LIVE_MAX_DOCUMENTS - 1; i++) await f.create();
    for (const a of sources) {
      f.d1.db.prepare('UPDATE live_share_docs SET revision = ? WHERE id = ?').run(LIVE_MAX_REVISION, a.doc);
      expect((await f.request(a.path + '/revoke', 'POST', f.owner, scope(a.head, f.original.id))).status).toBe(200);
    }
    const results = await Promise.all(sources.map(async a => f.request('/live/' + ID() + '/continue', 'POST', f.owner, {
      generation: ID(), source: { ...fields(a.head), id: a.doc, originalId: f.original.id, revision: LIVE_MAX_REVISION }, ...(await f.grant()).value, ...next(),
    })));
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    expect(results.find(r => r.status === 409)?.body.error).toBe('owner_limit');
    expect(f.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n).toBe(LIVE_MAX_DOCUMENTS);
    for (const a of sources) expect((await f.request(a.path, 'GET', f.owner)).body).toMatchObject({ revision: LIVE_MAX_REVISION, role: null });
    expect(f.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_orphans').get()?.n).toBe(0);
  });

  test('wrong key, malformed ciphertext, limits and caller-controlled fields fail safely', async () => {
    const f = await fixture();
    const data = { generation: ID(), original: f.original, ...(await f.grant()).value, ...next() };
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { ...data, keyId: ID() })).body.error).toBe('wrong_key');
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { ...data, content: { ...data.content, text: 'secret' } })).status).toBe(400);
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { ...data, content: { ...data.content, ct: 'Z'.repeat(LIVE_MAX_DOC_BYTES + 5000) } })).status).toBe(413);
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { ...data, role: 'owner' })).status).toBe(400);
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { ...data, expiresAt: f.now() })).status).toBe(400);
    expect((await f.request('/live/' + ID(), 'POST', f.owner, { ...data, wrappedKey: { ...data.wrappedKey, ct: 'a' } })).status).toBe(400);
    const a = await f.create();
    f.d1.db.prepare('UPDATE live_share_docs SET revision = ? WHERE id = ?').run(LIVE_MAX_REVISION, a.doc);
    expect((await f.request(a.path, 'PUT', a.auth, { ...fields(a.head), revision: LIVE_MAX_REVISION, ...next() })).status).toBe(409);
    for (let i = 1; i < LIVE_MAX_DOCUMENTS; i++) await f.create();
    expect((await f.request('/live/' + ID(), 'POST', f.owner, data)).status).toBe(409);
    expect(f.liveObjects()).toBe(LIVE_MAX_DOCUMENTS);
  });
});

describe('live ingress and original lifecycle', () => {
  test('blocked ingress performs no D1 readiness or authenticated grant work', async () => {
    const f = await fixture(), a = await f.create();
    const store = f.deps.liveShare!;
    const oldReady = store.ready.bind(store);
    let readyCalls = 0;
    store.ready = async () => { readyCalls++; return oldReady(); };
    f.deps.limiter = { allow: async () => false };
    for (const auth of [a.auth, f.owner, 'Live invalid', 'garbage']) {
      const result = await f.request(a.path, 'GET', auth);
      expect(result.status).toBe(429);
      expect(result.headers.get('Retry-After')).toBe('60');
    }
    expect(readyCalls).toBe(0);
    f.deps.limiter = undefined;
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(200);
    expect(readyCalls).toBe(1);
    f.d1.db.exec('DROP TRIGGER live_share_archive_on_original_delete');
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(503);
    expect((await f.request('/account/docs', 'GET', f.owner)).body).not.toHaveProperty('liveShareAvailable');
  });

  test('original deletion archives all its copies and defeats delayed CAS, reissue and Save Back even if original is restored', async () => {
    const f = await fixture(), a = await f.create(), b = await f.create();
    const originalPath = '/account/docs/' + f.original.id;
    expect((await f.request(originalPath, 'GET', f.owner)).status).toBe(200);
    const saved = await f.request(a.path, 'PUT', a.auth, { ...fields(a.head), ...next() });
    expect(saved.status).toBe(200);
    const h = saved.body as Head;
    // A stale DELETE must not revoke copies.
    const deleteAt = (revision: number) => f.fetch(TEST_API + originalPath + '?revision=' + revision + '&key=' + KEY_ID, { method: 'DELETE', headers: { Authorization: f.owner } });
    expect((await deleteAt(2)).status).toBe(409);
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(200);
    const arrived = deferred(), release = deferred(), originalPut = f.r2.put.bind(f.r2);
    f.r2.put = async (key, bytes) => { if (key.startsWith('live/' + a.doc + '/')) { arrived.resolve(); await release.promise; } await originalPut(key, bytes); };
    const stalled = f.request(a.path, 'PUT', a.auth, { ...fields(h), ...next() });
    await arrived.promise;
    // The database trigger remains in force even during a frontend/Worker kill switch.
    const store = f.deps.liveShare; f.deps.liveShare = undefined;
    expect((await deleteAt(1)).status).toBe(204);
    f.deps.liveShare = store;
    release.resolve();
    expect((await stalled).status).toBe(404); // The revoked guest is no longer authorized to see a conflict.
    f.r2.put = originalPut;
    for (const copy of [a,b]) {
      expect((await f.request(copy.path, 'GET', copy.auth)).status).toBe(404);
      expect((await f.request(copy.path, 'GET', f.owner)).body).toMatchObject({ originalDeleted:true, grantPresent:false, role:null, expiresAt:null });
    }
    expect((await f.request(a.path + '/history', 'GET', f.owner)).body.versions).toHaveLength(1);
    expect((await f.request(a.path + '/history?' + params(a.head), 'GET', f.owner)).body.content).toEqual(a.encrypted.content);
    expect((await f.request('/live/by-original/' + f.original.id, 'GET', f.owner)).body.copies).toEqual(expect.arrayContaining([expect.objectContaining({ id:a.doc, originalDeleted:true }), expect.objectContaining({ id:b.doc, originalDeleted:true })]));
    // Ordinary recreation intentionally works; it never unarchives the old copies.
    expect((await f.request(originalPath + '?base=1&key=' + KEY_ID, 'PUT', f.owner, { wrappedKey:wrap(), sealedTitle:wrap(), content:cipher() })).status).toBe(200);
    const revived = await f.request(originalPath, 'GET', f.owner);
    expect((await f.request(a.path + '/reissue', 'POST', f.owner, { ...fields(h), ...(await f.grant()).value, ...next() })).status).toBe(409);
    expect((await f.request(a.path, 'PUT', f.owner, { ...fields(h), ...next() })).status).toBe(409);
    expect((await f.request(originalPath + '?base=2&key=' + KEY_ID + '&keepDeleted=1', 'PUT', f.owner, { wrappedKey:wrap(), sealedTitle:wrap(), content:cipher(),
      liveSaveBack: { id:a.doc,...fields(h),grantPresent:false,fingerprint:revived.body.fingerprint } })).status).toBe(409);
    expect((await f.request(a.path, 'GET', a.auth)).status).toBe(404);
    expect(() => f.d1.db.prepare('UPDATE live_share_docs SET original_deleted=0 WHERE id=?').run(a.doc)).toThrow();
    expect((await f.request(originalPath, 'GET', f.owner)).body.revision).toBe(2);
    const fresh = await f.request('/live/' + ID(), 'POST', f.owner, { generation:ID(), original:{id:f.original.id,revision:2,fingerprint:revived.body.fingerprint}, ...(await f.grant()).value, ...next() });
    expect(fresh.status).toBe(201);
  });
});
