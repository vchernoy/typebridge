import { liveTestLocation } from './live-share-test-location';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unlockStamp } from './unlock-identity';
import { Account, IDLE_LOCK_MS } from './account';
import type { SignInProvider } from './sign-in';
import { accountTestServer, TEST_LIVE_INCARNATION, TEST_ORIGIN, testToken } from '../../server/src/test-account-server';
import { LiveShareStore } from '../../server/src/live-share-store';
import { newLiveId, consumeLiveLink } from './live-share-link';
import { createOwnedLiveShare, createOwnerLiveStore, revokeOwnedLiveShare, reissueOwnedLiveShare } from './live-share-owner';
import { readConfirmedOriginal, readOwnedLiveRevision, saveReviewedLiveRevisionBack } from './live-share-document';
import { createRecipientLiveStore } from './live-share-transport';
import { saveDocument } from './session';

const NOW = 1_700_000_000_000;
const initial = { title: 'Original', text: 'private original', format: 'markdown' } as const;
const edited = { ...initial, text: 'explicit owner edit' };
const signal = () => new AbortController().signal;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

async function fixture() {
  const server = accountTestServer({ now: () => Date.now() });
  server.deps.liveShare = new LiveShareStore(server.d1, server.r2, newLiveId, TEST_LIVE_INCARNATION);
  let auth: string | null = null;
  let failOwnerPut = false;
  let waitForToken: { entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | undefined;
  let holdResponse: { entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>>; matches: (r: Request) => boolean; replace?: (response: Response) => Promise<Response> | Response } | undefined;
  const provider: SignInProvider = {
    token: async () => {
      const waiting = waitForToken;
      if (waiting) { waitForToken = undefined; waiting.entered.resolve(); await waiting.release.promise; }
      return auth;
    },
    signIn: async () => { auth = await testToken('user_a', NOW, { seconds: 20_000 }); return true; },
    signOut: async () => { auth = null; },
    signedIn: () => auth !== null,
  };
  const requests: Request[] = [];
  const account = new Account(provider, TEST_ORIGIN + '/api/v1', async (url, init) => {
    const r = new Request(url, init); requests.push(r.clone());
    // Synthetic unavailable response on write; unchanged authoritative GETs
    // continue reaching the real Worker, so idle/autoretry behavior is testable.
    if (failOwnerPut && r.method === 'PUT' && r.url.includes('/live/')) return new Response('{}', { status: 503 });
    const response = await server.fetch(url, init);
    const waiting = holdResponse;
    if (waiting?.matches(r)) { holdResponse = undefined; waiting.entered.resolve(); await waiting.release.promise; return waiting.replace?.(response) ?? response; }
    return response;
  });
  await account.signInAndLoad();
  const setup = await account.startSetUp();
  await account.finishSetUp(setup);
  const originalId = newLiveId();
  await saveDocument(account.client, account.unlocked!, originalId, 0, { title: initial.title, content: { text: initial.text, format: initial.format } });
  const original = await readConfirmedOriginal(account, originalId);
  const made = await createOwnedLiveShare(account, original, '/editor.html', 'edit', NOW + 3 * IDLE_LOCK_MS);
  if (made.kind !== 'shared') throw new Error('Fixture create failed');
  const reviewed = () => readOwnedLiveRevision(account, made.identity);
  const armed = { entered: deferred<void>(), release: deferred<void>() };
  const arm = () => { waitForToken = armed; };
  const armResponse = (matches: (r: Request) => boolean, replace?: (response: Response) => Promise<Response> | Response) => { holdResponse = { ...armed, matches, replace }; };
  const mutationCount = () => requests.filter(r => r.method !== 'GET').length;
  const serverHead = () => server.d1.db.prepare('SELECT revision, epoch, token_hash FROM live_share_docs WHERE id=?').get(made.identity.id);
  const privateRevision = () => server.d1.db.prepare('SELECT revision FROM account_docs WHERE id=?').get(originalId)?.revision;
  return { server, account, original, originalId, made, reviewed, requests, armed, arm, armResponse, mutationCount, serverHead, privateRevision, failOwnerPuts: () => { failOwnerPut = true; }, recoveryCode: setup.recoveryCode };
}

describe('live owner account idle lock and actual network dispatch fencing', () => {
  it('real elapsed one-hour idle lock is not renewed by passive owner polling', async () => {
    const f = await fixture(), store = createOwnerLiveStore(f.account, f.made.identity);
    const touch = vi.spyOn(f.account, 'use');
    for (let elapsed = 0; elapsed < IDLE_LOCK_MS; elapsed += 10 * 60_000) {
      expect(await store.read(signal())).toMatchObject({ kind: 'snapshot' });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    }
    expect(touch).not.toHaveBeenCalled();
    expect(f.account.state).toMatchObject({ kind: 'locked', idle: true });
    const count = f.requests.length;
    expect(await store.read(signal())).toEqual({ kind: 'denied' });
    expect(f.requests).toHaveLength(count);
    // Even a real user unlock cannot reuse the former cached epoch key.
    await f.account.unlock('recovery-code', f.recoveryCode);
    expect(await store.commit(f.made.identity, edited, signal())).toEqual({ kind: 'denied' });
    expect(f.serverHead()?.revision).toBe(1);
    store.dispose?.();
  });

  it.each(['normal', '401', '403', 'mismatched', 'empty'] as const)('late guarded refresh (%s) cannot mutate a later independent unlock', async result => {
    const f = await fixture();
    f.account.lock();
    let reads = 0;
    f.armResponse(request => request.url.endsWith('/account/keys') && ++reads === 2, async response => {
      if (result === '401') return Response.json({ error: 'not_signed_in' }, { status: 401 });
      if (result === '403') return Response.json({ error: 'not_invited' }, { status: 403 });
      if (result === 'empty') return Response.json({ keys: [] });
      if (result === 'mismatched') {
        const body = await response.json() as { keys: { keyId: string }[] };
        return Response.json({ keys: body.keys.map(key => ({ ...key, keyId: newLiveId() })) });
      }
      return response;
    });
    const life = new AbortController();
    const pending = f.account.unlock('recovery-code', f.recoveryCode, { signal: life.signal });
    const rejection = expect(pending).rejects.toMatchObject({ name: 'AccountLockedError' });
    await f.armed.entered.promise;
    const old = unlockStamp(f.account.unlocked)!;
    expect(old).toBeDefined(); expect(Object.keys(old).sort()).toEqual(['keyId', 'token']);
    life.abort(); expect(f.account.unlocked).toBeNull();
    await f.account.unlock('recovery-code', f.recoveryCode);
    const fresh = unlockStamp(f.account.unlocked)!;
    expect(fresh.keyId).toBe(old.keyId); expect(fresh.token).not.toBe(old.token);
    f.armed.release.resolve(); await rejection;
    expect(unlockStamp(f.account.unlocked)).toBe(fresh);
    expect(f.account.state.kind).toBe('unlocked');
  });

  it.each(['401', '403', 'mismatched', 'empty'] as const)('current guarded refresh (%s) still applies the authoritative account state', async result => {
    const f = await fixture(); f.account.lock(); let reads = 0;
    f.armResponse(request => request.url.endsWith('/account/keys') && ++reads === 2, async response => {
      if (result === '401') return Response.json({ error: 'not_signed_in' }, { status: 401 });
      if (result === '403') return Response.json({ error: 'not_invited' }, { status: 403 });
      if (result === 'empty') return Response.json({ keys: [] });
      const body = await response.json() as { keys: { keyId: string }[] };
      return Response.json({ keys: body.keys.map(key => ({ ...key, keyId: newLiveId() })) });
    });
    const life = new AbortController(), pending = f.account.unlock('recovery-code', f.recoveryCode, { signal: life.signal });
    await f.armed.entered.promise;
    expect(f.account.unlocked).not.toBeNull(); f.armed.release.resolve(); await pending;
    expect(f.account.unlocked).toBeNull();
    expect(f.account.state.kind).toBe(result === '401' ? 'signed-out' : result === '403' ? 'not-invited' : result === 'empty' ? 'needs-setup' : 'locked');
  });

  it('a bound owner store ends permanently on lock, observed disable or dispose; fresh same-key unlock cannot revive it', async () => {
    const f = await fixture(), binding = { identity: f.made.identity, originalId: f.originalId, keyId: f.account.unlocked!.keyId, mode: 'edit' as const };
    const store = createOwnerLiveStore(f.account, binding.identity, binding);
    expect(await store.read(signal())).toMatchObject({ kind: 'snapshot' });
    f.account.lock(); await f.account.unlock('recovery-code', f.recoveryCode);
    const count = f.requests.length;
    expect(await store.read(signal())).toEqual({ kind: 'denied' });
    expect(await store.commit(binding.identity, edited, signal())).toEqual({ kind: 'denied' });
    expect(f.requests).toHaveLength(count); store.dispose?.();
    let enabled = true;
    const disabled = createOwnerLiveStore(f.account, binding.identity, binding, () => enabled);
    expect(await disabled.read(signal())).toMatchObject({ kind: 'snapshot' });
    enabled = false; expect(await disabled.read(signal())).toEqual({ kind: 'denied' });
    enabled = true;
    const unchanged = f.requests.length;
    expect(await disabled.read(signal())).toEqual({ kind: 'denied' });
    expect(f.requests).toHaveLength(unchanged); disabled.dispose?.();
    const disposed = createOwnerLiveStore(f.account, binding.identity, binding);
    expect(await disposed.read(signal())).toMatchObject({ kind: 'snapshot' }); disposed.dispose?.();
    const end = f.requests.length;
    expect(await disposed.read(signal())).toEqual({ kind: 'denied' });
    expect(await disposed.commit(binding.identity, edited, signal())).toEqual({ kind: 'denied' });
    expect(f.requests).toHaveLength(end); expect(f.serverHead()?.revision).toBe(1);
  });

  it('automatic owner attempts with successful unchanged Worker reads and repeated 503 PUTs do not renew real idle lock', async () => {
    const f = await fixture(), store = createOwnerLiveStore(f.account, f.made.identity);
    f.failOwnerPuts();
    const touch = vi.spyOn(f.account, 'use'), before = f.mutationCount();
    for (let elapsed = 0; elapsed < IDLE_LOCK_MS; elapsed += 10 * 60_000) {
      expect(await store.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { identity: f.made.identity } });
      expect(await store.commit(f.made.identity, edited, signal(), 'auto')).toEqual({ kind: 'unavailable' });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    }
    expect(touch).not.toHaveBeenCalled();
    expect(f.mutationCount()).toBe(before + 6);
    expect(f.account.state).toMatchObject({ kind: 'locked', idle: true });
    expect(await store.read(signal())).toEqual({ kind: 'denied' });
    expect(await store.commit(f.made.identity, edited, signal(), 'auto')).toEqual({ kind: 'denied' });
    expect(f.mutationCount()).toBe(before + 6);
    expect(f.serverHead()?.revision).toBe(1);
    store.dispose?.();
  });

  it('explicit owner edit renews idle timeout normally, passive reads do not renew it afterward', async () => {
    const f = await fixture(), store = createOwnerLiveStore(f.account, f.made.identity);
    await vi.advanceTimersByTimeAsync(50 * 60_000);
    expect(await store.read(signal())).toMatchObject({ kind: 'snapshot' });
    expect(await store.commit(f.made.identity, edited, signal())).toMatchObject({ kind: 'saved', identity: { revision: 2 } });
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(f.account.state.kind).toBe('unlocked');
    expect(await store.read(signal())).toMatchObject({ kind: 'snapshot' });
    await vi.advanceTimersByTimeAsync(49 * 60_000);
    expect(f.account.state).toMatchObject({ kind: 'locked', idle: true });
    expect(await store.read(signal())).toEqual({ kind: 'denied' });
    store.dispose?.();
  });

  it.each(['create', 'revoke', 'reissue', 'owner-put', 'save-back'] as const)('manual lock during JWT acquisition prevents any %s mutation dispatch', async action => {
    const f = await fixture(), store = createOwnerLiveStore(f.account, f.made.identity);
    let reviewed = await f.reviewed();
    if (action === 'reissue') {
      expect((await revokeOwnedLiveShare(f.account, reviewed)).kind).toBe('revoked');
      reviewed = await f.reviewed();
    }
    if (action === 'owner-put') expect(await store.read(signal())).toMatchObject({ kind: 'snapshot' });
    const before = f.mutationCount(), originalHead = f.serverHead(), priv = f.privateRevision();
    const docs = f.server.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n;
    let operation: Promise<unknown>;
    if (action === 'save-back') {
      const put = f.account.client.put.bind(f.account.client);
      vi.spyOn(f.account.client, 'put').mockImplementationOnce((...args) => { f.arm(); return put(...args); });
      operation = saveReviewedLiveRevisionBack(f.account, reviewed, f.original);
    } else {
      const method = action === 'create' ? 'liveOwnerCreate' : action === 'revoke' ? 'liveOwnerRevoke' : action === 'reissue' ? 'liveOwnerReissue' : 'liveOwnerPut';
      const dispatch = f.account.client[method].bind(f.account.client);
      vi.spyOn(f.account.client, method).mockImplementationOnce((...args) => { f.arm(); return dispatch(...args); });
      operation = action === 'create' ? createOwnedLiveShare(f.account, f.original, '/editor.html', 'edit', NOW + 60_000)
        : action === 'revoke' ? revokeOwnedLiveShare(f.account, reviewed)
        : action === 'reissue' ? reissueOwnedLiveShare(f.account, reviewed, '/editor.html', 'edit', NOW + 60_000)
        : store.commit(f.made.identity, edited, signal());
    }
    const result = action === 'save-back'
      ? expect(operation).rejects.toMatchObject({ code: 'locked_before_dispatch' })
      : expect(operation).resolves.toEqual({ kind: 'denied' });
    await f.armed.entered.promise; // AccountClient has already entered its awaited token provider.
    expect(f.mutationCount()).toBe(before);
    f.account.lock();
    expect(f.account.unlocked).toBeNull();
    f.armed.release.resolve();
    await result;
    expect(f.mutationCount()).toBe(before);
    expect(f.serverHead()).toEqual(originalHead);
    expect(f.privateRevision()).toBe(priv);
    expect(f.server.d1.db.prepare('SELECT COUNT(*) AS n FROM live_share_docs').get()?.n).toBe(docs);
    store.dispose?.();
  });

  it('aborting during JWT acquisition also prevents a live PUT dispatch without a lock', async () => {
    const f = await fixture(), store = createOwnerLiveStore(f.account, f.made.identity);
    expect(await store.read(signal())).toMatchObject({ kind: 'snapshot' });
    const put = f.account.client.liveOwnerPut.bind(f.account.client);
    vi.spyOn(f.account.client, 'liveOwnerPut').mockImplementationOnce((...args) => { f.arm(); return put(...args); });
    const before = f.mutationCount(), cancel = new AbortController();
    const saving = store.commit(f.made.identity, edited, cancel.signal);
    await f.armed.entered.promise;
    cancel.abort(); f.armed.release.resolve();
    expect(await saving).toEqual({ kind: 'unavailable' });
    expect(f.mutationCount()).toBe(before);
    expect(f.account.state.kind).toBe('unlocked');
    expect(f.serverHead()?.revision).toBe(1);
    store.dispose?.();
  });

  it('lock AFTER actual owner PUT acceptance does not report rollback or dismiss the committed revision', async () => {
    const f = await fixture(), store = createOwnerLiveStore(f.account, f.made.identity);
    expect(await store.read(signal())).toMatchObject({ kind: 'snapshot' });
    f.armResponse(r => r.method === 'PUT' && r.url.includes('/live/'));
    const saving = store.commit(f.made.identity, edited, signal());
    await f.armed.entered.promise; // actual Worker committed, response withheld
    expect(f.serverHead()?.revision).toBe(2);
    f.account.lock();
    f.armed.release.resolve();
    expect(await saving).toEqual({ kind: 'unavailable' });
    const { location, history } = liveTestLocation(f.made.href, TEST_ORIGIN);
    const route = consumeLiveLink(location, history);
    if (route.kind !== 'live') throw new Error('Fixture link failed');
    const guest = await createRecipientLiveStore(TEST_ORIGIN, route.capability, f.server.fetch);
    expect(await guest.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { content: edited, identity: { revision: 2 } } });
    store.dispose?.();
  });

  it('already committed private Save Back returns actual acknowledged revision even after lock', async () => {
    const f = await fixture(), store = createOwnerLiveStore(f.account, f.made.identity);
    expect(await store.read(signal())).toMatchObject({ kind: 'snapshot' });
    const saved = await store.commit(f.made.identity, edited, signal());
    if (saved.kind !== 'saved') throw new Error('Fixture owner edit failed');
    const reviewed = await readOwnedLiveRevision(f.account, saved.identity);
    f.armResponse(r => r.method === 'PUT' && r.url.includes('/account/docs/'));
    const saving = saveReviewedLiveRevisionBack(f.account, reviewed, f.original);
    await f.armed.entered.promise;
    expect(f.privateRevision()).toBe(2);
    f.account.lock();
    f.armed.release.resolve();
    expect(await saving).toBe(2); // Worker acknowledged, never claim lock rolled it back.
    expect(f.privateRevision()).toBe(2);
    store.dispose?.();
  });
});
