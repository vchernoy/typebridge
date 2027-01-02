import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { accountTestServer, TEST_LIVE_INCARNATION, TEST_API, TEST_ORIGIN, testToken } from '../../server/src/test-account-server';
import { LiveShareStore } from '../../server/src/live-share-store';
import { AccountClient, LiveSaveBackAcknowledgementError } from './client';
import { generateKey, sealLiveDocument, wrapLiveKey, toBase64Url } from './keys';
import { newLiveId, newLiveToken, liveTokenHash, liveShareHref, consumeLiveLink } from './live-share-link';
import { createRecipientLiveStore, readLiveJson, trustedLiveOrigin } from './live-share-transport';
import { commitRotation, prepareRotation, setUpAccount, saveDocument, openStoredDocument } from './session';
import type { LiveIdentity } from './live-share-protocol';
import { readConfirmedOriginal, readOwnedLiveRevision, saveReviewedLiveRevisionBack } from './live-share-document';
import { createOwnedLiveShare, createOwnerLiveStore, revokeOwnedLiveShare, reissueOwnedLiveShare } from './live-share-owner';

import { liveTestLocation } from './live-share-test-location';

const NOW = 1_700_000_000_000;
const initial = { title: 'Document', text: 'secret original 👋', format: 'markdown' } as const;
const edited = { ...initial, text: 'secret remote edit' };
const signal = () => new AbortController().signal;

async function fixture(role: 'view' | 'edit' = 'edit') {
  const server = accountTestServer({ now: NOW });
  server.deps.liveShare = new LiveShareStore(server.d1, server.r2, newLiveId, TEST_LIVE_INCARNATION);
  const auth = await testToken('user_a', NOW);
  const client = new AccountClient(TEST_API, async () => auth, server.fetch);
  const unlocked = await setUpAccount(client), originalId = newLiveId();
  await saveDocument(client, unlocked, originalId, 0, { title: initial.title, content: { text: initial.text, format: initial.format } });
  const original = await client.get(originalId);
  const liveKey = await generateKey(), token = newLiveToken();
  const identity: LiveIdentity = { id: newLiveId(), generation: newLiveId(), revision: 1, commitId: newLiveId(), epoch: 1 };
  const result = await server.fetch(TEST_API + '/live/' + identity.id, { method: 'POST', headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ generation: identity.generation, nextCommitId: identity.commitId, keyId: unlocked.keyId,
      tokenHash: await liveTokenHash(token), role, expiresAt: NOW + 60_000,
      original: { id: originalId, revision: 1, fingerprint: original?.fingerprint },
      wrappedKey: await wrapLiveKey(unlocked.masterKey, liveKey, identity.id, identity.generation, 1, originalId),
      content: await sealLiveDocument(liveKey, identity, initial) }) });
  expect(result.status).toBe(201);
  const href = await liveShareHref('/editor.html', identity, token, liveKey);
  const key = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', liveKey)));
  return { server, client, unlocked, originalId, identity, href, token, key, auth };
}

function consume(href: string) {
  const { location, history } = liveTestLocation(href, TEST_ORIGIN), replaced = vi.fn(history.replaceState);
  const result = consumeLiveLink(location, { replaceState: replaced });
  expect(result.kind).toBe('live');
  if (result.kind !== 'live') throw new Error('Unexpected route');
  expect(replaced).toHaveBeenCalledExactlyOnceWith(null, '', '/editor.html?live=1');
  return { ...result, replaced };
}

describe('strict live link fragment lifecycle', () => {
  it('scrubs before exposing opaque capability, and reload without fragment fails closed', async () => {
    const f = await fixture();
    expect(new URL(f.href, TEST_ORIGIN).search).toBe('?live=1');
    const consumed = consume(f.href);
    expect(JSON.stringify(consumed.capability)).not.toContain(f.token);
    expect(JSON.stringify(consumed.capability)).not.toContain(f.key);
    expect((await consumed.capability.importKey()).extractable).toBe(false);
    const replaced = vi.fn();
    expect(consumeLiveLink(new URL('/editor.html?live=1', TEST_ORIGIN), { replaceState: replaced })).toEqual({ kind: 'missing' });
    expect(replaced).toHaveBeenCalledExactlyOnceWith(null, '', '/editor.html?live=1');
    expect(consumeLiveLink(new URL('/editor.html#doc=1.portable', TEST_ORIGIN), { replaceState: vi.fn() })).toEqual({ kind: 'ordinary' });
  });

  it('malformed, wrong route, duplicate query or failed scrub exposes no capability', async () => {
    const f = await fixture();
    for (const href of [f.href + '.garbage', f.href.replace('?live=1', '?live=1&live=1'), f.href.replace('/editor.html', '/other'), f.href.replace('?live=1', ''), f.href.replace(f.key, f.key.slice(0, -1) + 'B')]) {
      const { location, history } = liveTestLocation(href, TEST_ORIGIN), replaceState = vi.fn(history.replaceState);
      const result = consumeLiveLink(location, { replaceState });
      expect(result).toEqual({ kind: 'invalid' });
      expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/editor.html?live=1');
    }
    expect(consumeLiveLink(new URL(f.href, TEST_ORIGIN), { replaceState: () => { throw new Error('blocked'); } })).toEqual({ kind: 'scrub_failed' });
    expect(consumeLiveLink(new URL(f.href, TEST_ORIGIN), { replaceState: vi.fn() })).toEqual({ kind: 'scrub_failed' });
    expect(() => trustedLiveOrigin('https://trusted.test/evil')).toThrow();
    expect(() => trustedLiveOrigin('http://remote.test')).toThrow();
  });
});

describe('actual pinned API recipient transport via Worker/SQLite/R2', () => {
  it('rejects an untrusted API before any capability request', async () => {
    const f = await fixture(), route = consume(f.href), fetcher = vi.fn();
    await expect(createRecipientLiveStore(TEST_ORIGIN, route.capability, fetcher, 'https://evil.example/api/v1')).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('independent windows decrypt and CAS; stale writer conflicts, original stays unchanged, no secret in URLs/body', async () => {
    const f = await fixture(), a = consume(f.href), b = consume(f.href);
    const requests: Request[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      expect(a.replaced).toHaveBeenCalled();
      expect(b.replaced).toHaveBeenCalled();
      const request = new Request(url, init);
      requests.push(request.clone());
      expect(new URL(request.url).origin).toBe(new URL(TEST_API).origin);
      expect(request.url).not.toContain(f.token);
      expect(request.url).not.toContain(f.key);
      expect(request.headers.get('Authorization')).toBe('Live ' + f.token);
      expect(request.credentials).toBe('omit'); expect(request.cache).toBe('no-store');
      expect(request.redirect).toBe('error'); expect(request.referrerPolicy).toBe('no-referrer');
      expect(request.mode).toBe('cors');
      if (request.method === 'PUT') {
        const body = await request.clone().text();
        expect(body).not.toContain(f.token); expect(body).not.toContain(f.key); expect(body).not.toContain(edited.text);
      }
      return f.server.fetch(url, init);
    };
    const one = await createRecipientLiveStore(TEST_ORIGIN, a.capability, fetcher);
    const two = await createRecipientLiveStore(TEST_ORIGIN, b.capability, fetcher);
    expect(await one.read(signal())).toEqual({ kind: 'snapshot', snapshot: { identity: f.identity, role: 'edit', content: initial } });
    expect(await two.read(signal())).toEqual({ kind: 'snapshot', snapshot: { identity: f.identity, role: 'edit', content: initial } });
    const saved = await one.commit(f.identity, edited, signal());
    expect(saved.kind).toBe('saved');
    expect(await two.commit(f.identity, { ...initial, text: 'stale' }, signal())).toEqual({ kind: 'conflict' });
    const latest = await two.read(signal());
    expect(latest).toMatchObject({ kind: 'snapshot', snapshot: { content: edited, identity: { revision: 2 } } });
    expect(requests.length).toBe(8);
    expect(await openStoredDocument(f.client, f.unlocked, f.originalId)).toEqual({ revision: 1, title: initial.title, content: { text: initial.text, format: initial.format } });
  });

  it('six guests and two independent owner stores reauthorize unchanged heads without repeated ciphertext reads', async () => {
    const f = await fixture();
    // A synthetic minute represents 30 checks/window. Count actual Worker SQL
    // statements, R2 object reads and response body bytes, not estimates.
    const calls = { count: 0, sql: 0, fence: 0, r2: 0, bytes: 0 };
    const prepare = f.server.d1.prepare.bind(f.server.d1);
    vi.spyOn(f.server.d1, 'prepare').mockImplementation(sql => { if (sql.includes('SELECT * FROM live_share_docs')) calls.sql++; if (sql.startsWith('SELECT 1 WHERE EXISTS (SELECT 1 FROM live_share_incarnation')) calls.fence++; return prepare(sql); });
    const get = f.server.r2.get.bind(f.server.r2);
    vi.spyOn(f.server.r2, 'get').mockImplementation(key => { if (key.startsWith('live/')) calls.r2++; return get(key); });
    const fetcher: typeof fetch = async (url, init) => {
      calls.count++;
      const response = await f.server.fetch(url, init);
      calls.bytes += (await response.clone().arrayBuffer()).byteLength;
      return response;
    };
    const client = new AccountClient(TEST_API, async () => f.auth, fetcher);
    const account = { client, unlocked: f.unlocked, use: () => f.unlocked, onChange: () => () => {} };
    const owners = Array.from({ length: 2 }, () => createOwnerLiveStore(account, f.identity));
    const guests = await Promise.all(Array.from({ length: 6 }, () => createRecipientLiveStore(TEST_ORIGIN, consume(f.href).capability, fetcher)));
    const stores = [...owners, ...guests];
    const readAll = async () => {
      const answers = await Promise.all(stores.map(store => store.read(signal())));
      expect(answers).toHaveLength(8);
      expect(answers.every(r => r.kind === 'snapshot')).toBe(true);
      return answers;
    };
    await readAll();
    expect(calls).toMatchObject({ count: 16, sql: 24, fence: 16, r2: 8 });
    Object.assign(calls, { count: 0, sql: 0, fence: 0, r2: 0, bytes: 0 });
    for (let tick = 0; tick < 30; tick++) await readAll();
    expect(calls).toMatchObject({ count: 240, sql: 240, fence: 240, r2: 0 });
    expect(calls.bytes).toBeLessThan(240 * 700);
    expect(await guests[0].commit(f.identity, edited, signal())).toMatchObject({ kind: 'saved' });
    Object.assign(calls, { count: 0, sql: 0, fence: 0, r2: 0, bytes: 0 });
    const latest = await readAll();
    expect(latest.every(r => r.kind === 'snapshot' && r.snapshot.content.text === edited.text)).toBe(true);
    expect(calls).toMatchObject({ count: 16, sql: 24, fence: 16, r2: 8 });
    const current = latest[0];
    if (current.kind !== 'snapshot') throw new Error('Missing latest snapshot');
    const original = await readOwnedLiveRevision(account, current.snapshot.identity);
    expect(await revokeOwnedLiveShare(account, original)).toMatchObject({ kind: 'revoked' });
    for (const store of stores) {
      expect(await store.read(signal())).toEqual({ kind: 'denied' });
      store.dispose?.();
    }
  });

  it('View cannot PUT, wrong key cannot decrypt, and revoke denies both existing windows', async () => {
    const f = await fixture('view'), consumed = consume(f.href);
    const fetcher = vi.fn(f.server.fetch);
    const one = await createRecipientLiveStore(TEST_ORIGIN, consumed.capability, fetcher);
    expect(await one.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { role: 'view' } });
    expect(await one.commit(f.identity, edited, signal())).toEqual({ kind: 'denied' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const wrong = consume(f.href.replace(f.key, newLiveToken()));
    expect(await (await createRecipientLiveStore(TEST_ORIGIN, wrong.capability, f.server.fetch)).read(signal())).toEqual({ kind: 'unavailable' });
    const revoke = await f.server.fetch(TEST_API + '/live/' + f.identity.id + '/revoke', { method: 'POST', headers: { Authorization: 'Bearer ' + f.auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ generation: f.identity.generation, epoch: f.identity.epoch, originalId: f.originalId }) });
    expect(revoke.status).toBe(200);
    expect(await one.read(signal())).toEqual({ kind: 'denied' });
    const two = await createRecipientLiveStore(TEST_ORIGIN, consume(f.href).capability, f.server.fetch);
    expect(await two.read(signal())).toEqual({ kind: 'denied' });
  });

  it('an old cancelled denial cannot erase a newer verified transport head', async () => {
    const f = await fixture(), old = new AbortController();
    let release!: (r: Response) => void;
    const delayed = new Promise<Response>(resolve => { release = resolve; });
    let first = true;
    const fetcher: typeof fetch = (url, init) => {
      if (first) { first = false; return delayed; }
      return f.server.fetch(url, init);
    };
    const store = await createRecipientLiveStore(TEST_ORIGIN, consume(f.href).capability, fetcher);
    const stale = store.read(old.signal);
    expect(await store.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { identity: f.identity } });
    old.abort();
    release(new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }));
    expect(await stale).toEqual({ kind: 'unavailable' });
    expect(await store.commit(f.identity, edited, signal())).toMatchObject({ kind: 'saved', identity: { revision: 2 } });
  });

  it('pins generation/epoch and never starts a request for an aborted read', async () => {
    const f = await fixture();
    const altered = consume(f.href.replace(f.identity.generation, randomBytes(16).toString('hex')));
    const fetcher = vi.fn(f.server.fetch);
    const store = await createRecipientLiveStore(TEST_ORIGIN, altered.capability, fetcher);
    expect(await store.read(signal())).toEqual({ kind: 'denied' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const c = new AbortController(); c.abort();
    expect(await store.read(c.signal)).toEqual({ kind: 'unavailable' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await readLiveJson(new Response('x'.repeat(4 * 1024 * 1024 + 4097)))).toBeUndefined();
  });
});

describe('explicit owner sharing controls and real owner transport', () => {
  it('owner creates bound View link, edits independently, revokes all, reissues fresh epoch and explicitly Saves Back', async () => {
    const server = accountTestServer({ now: NOW });
    server.deps.liveShare = new LiveShareStore(server.d1, server.r2, newLiveId, TEST_LIVE_INCARNATION);
    const token = await testToken('user_a', NOW), requests: Request[] = [];
    // The exact configured cross-origin production API is used by owner transport too.
    const client = new AccountClient(TEST_API, async () => token, async (url, init) => {
      const request = new Request(url, init); requests.push(request.clone());
      if (request.url.includes('/live/')) {
        expect(request.redirect).toBe('error'); expect(request.referrerPolicy).toBe('no-referrer');
        expect(request.credentials).toBe('omit'); expect(request.cache).toBe('no-store');
        expect(request.headers.get('Authorization')).toBe('Bearer ' + token);
      }
      return server.fetch(url, init);
    });
    const unlocked = await setUpAccount(client), owner = { client, use: () => unlocked, unlocked, onChange: () => () => undefined };
    const originalId = newLiveId();
    await saveDocument(client, unlocked, originalId, 0, { title: initial.title, content: { text: initial.text, format: initial.format } });
    const confirmed = await readConfirmedOriginal(owner, originalId);
    const made = await createOwnedLiveShare(owner, confirmed, '/editor.html', 'view', NOW + 60_000);
    expect(made.kind).toBe('shared');
    if (made.kind !== 'shared') throw new Error('Unexpected create failure');
    const secrets = new URL(made.href, TEST_ORIGIN).hash.split('.').slice(-2);
    const createBody = await requests.find(r => r.method === 'POST' && r.url.includes('/live/'))!.text();
    expect(createBody).not.toContain(secrets[0]!); expect(createBody).not.toContain(secrets[1]!);
    expect(createBody).not.toContain(initial.text);
    const reader = await createRecipientLiveStore(TEST_ORIGIN, consume(made.href).capability, server.fetch);
    const ownerStore = createOwnerLiveStore(owner, made.identity);
    expect(await reader.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { role: 'view', content: initial } });
    expect(await ownerStore.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { role: 'edit', content: initial } });
    const saved = await ownerStore.commit(made.identity, edited, signal());
    expect(saved.kind).toBe('saved');
    if (saved.kind !== 'saved') throw new Error('Unexpected owner edit failure');
    expect(await reader.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { role: 'view', content: edited } });
    // No implicit Save Back after owner edits.
    expect(await openStoredDocument(client, unlocked, originalId)).toEqual({ revision: 1, title: initial.title, content: { text: initial.text, format: initial.format } });
    const reviewed = await readOwnedLiveRevision(owner, saved.identity);
    expect(await revokeOwnedLiveShare(owner, reviewed)).toEqual({ kind: 'revoked', identity: saved.identity });
    expect(await reader.read(signal())).toEqual({ kind: 'denied' });
    expect(await ownerStore.read(signal())).toEqual({ kind: 'denied' });
    // Owner still has access to the explicitly revoked working copy for recovery.
    const closed = await readOwnedLiveRevision(owner, saved.identity);
    expect(closed.grantPresent).toBe(false);
    const next = await reissueOwnedLiveShare(owner, closed, '/editor.html', 'edit', NOW + 60_000);
    expect(next.kind).toBe('shared');
    if (next.kind !== 'shared') throw new Error('Unexpected reissue failure');
    expect(next.identity.epoch).toBe(made.identity.epoch + 1);
    expect(next.identity.revision).toBe(saved.identity.revision + 1);
    const rotated = new URL(next.href, TEST_ORIGIN).hash.split('.').slice(-2);
    expect(rotated[0]).not.toBe(secrets[0]); expect(rotated[1]).not.toBe(secrets[1]);
    expect(await (await createRecipientLiveStore(TEST_ORIGIN, consume(made.href).capability, server.fetch)).read(signal())).toEqual({ kind: 'denied' });
    expect(await (await createRecipientLiveStore(TEST_ORIGIN, consume(next.href).capability, server.fetch)).read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { role: 'edit', content: edited } });
    const reviewedAgain = await readOwnedLiveRevision(owner, next.identity);
    expect(await saveReviewedLiveRevisionBack(owner, reviewedAgain, confirmed)).toBe(2);
    expect(await openStoredDocument(client, unlocked, originalId)).toEqual({ revision: 2, title: edited.title, content: { text: edited.text, format: edited.format } });
    const history = await client.liveOwnerHistory(next.identity.id) as { versions: { revision: number }[] };
    expect(history.versions.map(v => v.revision)).toEqual([2, 1]);
  });

  it('stale original creation is refused; owner lock invalidates saved transport key and prevents remote write', async () => {
    const f = await fixture();
    let unlocked: typeof f.unlocked | null = f.unlocked;
    const owner = { client: f.client, use: () => unlocked, get unlocked() { return unlocked; }, onChange: () => () => undefined };
    const original = await readConfirmedOriginal(owner, f.originalId);
    await saveDocument(f.client, f.unlocked, f.originalId, 1, { title: 'new original', content: { text: 'newer', format: 'plain' } });
    expect(await createOwnedLiveShare(owner, original, '/editor.html', 'edit', NOW + 60_000)).toEqual({ kind: 'conflict' });
    const store = createOwnerLiveStore(owner, f.identity);
    expect(await store.read(signal())).toMatchObject({ kind: 'snapshot' });
    unlocked = null;
    expect(await store.commit(f.identity, edited, signal())).toEqual({ kind: 'denied' });
    const guest = await createRecipientLiveStore(TEST_ORIGIN, consume(f.href).capability, f.server.fetch);
    expect(await guest.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { content: initial, identity: f.identity } });
  });

  it('a key replaced while the copy is uploaded creates no link, and the owner learns why (#790)', async () => {
    const server = accountTestServer({ now: NOW });
    server.deps.liveShare = new LiveShareStore(server.d1, server.r2, newLiveId, TEST_LIVE_INCARNATION);
    const client = new AccountClient(TEST_API, async () => testToken('user_a', NOW), server.fetch);
    const unlocked = await setUpAccount(client), originalId = newLiveId();
    await saveDocument(client, unlocked, originalId, 0, { title: initial.title, content: { text: initial.text, format: initial.format } });
    const owner = { client, use: () => unlocked, unlocked };
    const original = await readConfirmedOriginal(owner, originalId);
    const put = server.r2.put.bind(server.r2);
    server.r2.put = async (key, value) => {
      if (key.startsWith('live/')) await commitRotation(client, unlocked, await prepareRotation(unlocked));
      await put(key, value);
    };
    expect(await createOwnedLiveShare(owner, original, '/editor.html', 'edit', NOW + 60_000)).toEqual({ kind: 'key-changed' });
    expect(server.d1.db.prepare('SELECT id FROM live_share_docs').all()).toEqual([]);
  });
});


describe('ambiguous successful write acknowledgements from actual Worker', () => {
  it.each(['recipient', 'owner'] as const)('%s preserves verified baseline across invalid success ACKs and reconciles exact saved content', async role => {
    const f = await fixture();
    let badAck: 'missing' | 'malformed' | 'wrong-id' | 'wrong-revision' | 'wrong-commit' | undefined;
    let puts = 0;
    const fetcher: typeof fetch = async (url, init) => {
      const response = await f.server.fetch(url, init);
      if (init?.method !== 'PUT') return response;
      puts++;
      expect(response.status).toBe(200); // Worker really committed first
      const good = await response.json() as Record<string, unknown>;
      const body = badAck === 'missing' ? '{}' : badAck === 'malformed' ? 'not JSON'
        : JSON.stringify({ ...good, ...(badAck === 'wrong-id' ? { id: newLiveId() }
          : badAck === 'wrong-revision' ? { revision: Number(good.revision) + 1 } : { commitId: newLiveId() }) });
      return new Response(body, { status: 200 });
    };
    const ownerClient = new AccountClient(TEST_API, async () => f.auth, fetcher);
    const store = role === 'owner'
      ? createOwnerLiveStore({ client: ownerClient, unlocked: f.unlocked, use: () => f.unlocked, onChange: () => () => undefined }, f.identity)
      : await createRecipientLiveStore(TEST_ORIGIN, consume(f.href).capability, fetcher);
    let base = f.identity;
    for (const [i, kind] of (['missing', 'malformed', 'wrong-id', 'wrong-revision', 'wrong-commit'] as const).entries()) {
      badAck = kind;
      expect(await store.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { identity: base } });
      const content = { ...edited, text: edited.text + i };
      expect(await store.commit(base, content, signal())).toEqual({ kind: 'unavailable' });
      expect(puts).toBe(i + 1);
      const read = await store.read(signal());
      expect(read).toMatchObject({ kind: 'snapshot', snapshot: { identity: { revision: base.revision + 1 }, content } });
      if (read.kind !== 'snapshot') throw new Error('Cannot reconcile');
      expect(await store.commit(base, content, signal())).toEqual({ kind: 'conflict' });
      expect(puts).toBe(i + 1); // stale retry not transmitted, no duplicate revision
      base = read.snapshot.identity;
    }
    store.dispose?.();
  });

  it.each(['{}', 'not JSON', 'null', '[]', '{"revision":"2"}', '{"revision":99}', '{"revision":2,"id":"unrelated"}'])('guarded Save Back treats malformed success %s as unknown commit, not success or denial', async body => {
    const f = await fixture();
    let puts = 0;
    const client = new AccountClient(TEST_API, async () => f.auth, async (url, init) => {
      const actual = await f.server.fetch(url, init);
      if (init?.method === 'PUT' && String(url).includes('/account/docs/')) {
        expect(actual.status).toBe(200);
        puts++;
        return new Response(body, { status: 200 });
      }
      return actual;
    });
    const owner = { client, unlocked: f.unlocked, use: () => f.unlocked, onChange: () => () => undefined };
    const store = createOwnerLiveStore(owner, f.identity);
    expect(await store.read(signal())).toMatchObject({ kind: 'snapshot' });
    const saved = await store.commit(f.identity, edited, signal());
    if (saved.kind !== 'saved') throw new Error('Setup failed');
    const source = await readOwnedLiveRevision(owner, saved.identity), original = await readConfirmedOriginal(owner, f.originalId);
    await expect(saveReviewedLiveRevisionBack(owner, source, original)).rejects.toBeInstanceOf(LiveSaveBackAcknowledgementError);
    expect(puts).toBe(1);
    expect(await readConfirmedOriginal(owner, f.originalId)).toMatchObject({ revision: 2, content: edited });
    await expect(saveReviewedLiveRevisionBack(owner, source, original)).rejects.toMatchObject({ reason: 'original_changed' });
    expect(puts).toBe(1);
    store.dispose?.();
  });

  it('ordinary #446 save still returns the locally sealed revision, not the wrong server ACK number', async () => {
    const f = await fixture();
    const client = new AccountClient(TEST_API, async () => f.auth, async (url, init) => {
      const actual = await f.server.fetch(url, init);
      if (init?.method === 'PUT') { expect(actual.status).toBe(200); return new Response('{"revision":99}', { status: 200 }); }
      return actual;
    });
    expect(await saveDocument(client, f.unlocked, f.originalId, 1, { title: edited.title, content: { text: edited.text, format: edited.format } })).toBe(2);
    expect(await openStoredDocument(f.client, f.unlocked, f.originalId)).toMatchObject({ revision: 2, content: { text: edited.text } });
  });
});
