import { describe, expect, it } from 'vitest';
import { accountTestServer, TEST_API, testToken } from '../../server/src/test-account-server';
import { Account } from './account';
import { accountDocuments } from './documents';
import type { SignInProvider } from './sign-in';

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

function memoryStorage() {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
}

async function device(server: ReturnType<typeof accountTestServer>, code?: string, storage: { getItem(key: string): string | null; setItem(key: string, value: string): void } = memoryStorage()) {
  const account = new Account(signInAs('user_a'), TEST_API, server.fetch);
  await account.signInAndLoad();
  let recoveryCode = code;
  if (code) await account.unlock('recovery-code', code);
  else {
    const pending = await account.startSetUp();
    await account.finishSetUp(pending);
    recoveryCode = pending.recoveryCode;
  }
  return { account, docs: accountDocuments(account, storage), recoveryCode: recoveryCode! };
}

const doc = (text: string, title = 'Заметки') => ({ title, text, format: 'markdown' as const });

describe('account documents (#435)', () => {
  it('saves, opens on another device, and reports a save from a stale revision as a conflict', async () => {
    const server = accountTestServer({ now: NOW, env: { ACCOUNT_QUOTA_BYTES: '20000' } });
    const laptop = await device(server);
    expect(await laptop.docs.save('local-1', doc('first'))).toEqual({ ok: true, revision: 1 });
    expect(await laptop.docs.save('local-1', doc('second'))).toEqual({ ok: true, revision: 2 });
    expect(laptop.docs.linked('local-1')).toEqual({ accountId: 'local-1', revision: 2 });

    const phone = await device(server, laptop.recoveryCode);
    const listed = await phone.docs.list();
    expect(listed.ok && listed.docs.map((entry) => [entry.id, entry.title, entry.revision])).toEqual([['local-1', 'Заметки', 2]]);
    const opened = await phone.docs.open('local-1');
    expect(opened).toEqual({ ok: true, id: 'local-1', revision: 2, keyId: phone.account.unlocked!.keyId, content: doc('second') });
    // The phone keeps its copy as another local document, linked to the account one.
    phone.docs.link('phone-copy', 'local-1', 2, phone.account.unlocked!.keyId);
    expect(await phone.docs.save('phone-copy', doc('from the phone'))).toEqual({ ok: true, revision: 3 });

    // The laptop's next save is from revision 2: a conflict, not an overwrite.
    const keyId = laptop.account.unlocked!.keyId;
    expect(await laptop.docs.save('local-1', doc('laptop again'))).toEqual({ ok: false, reason: 'conflict', current: 3, keyId });
    expect((await laptop.docs.open('local-1')).ok && ((await laptop.docs.open('local-1')) as { content: { text: string } }).content.text).toBe('from the phone');
    // Replacing on purpose writes on top of the current revision.
    expect(await laptop.docs.save('local-1', doc('laptop again'), { revision: 3, keyId })).toEqual({ ok: true, revision: 4 });
  });

  it('needs an unlocked account, reports the quota, and refuses what it cannot read', async () => {
    const server = accountTestServer({ now: NOW, env: { ACCOUNT_QUOTA_BYTES: '1500' } });
    const { account, docs } = await device(server);
    expect((await docs.save('big', doc('x'.repeat(2000)))).ok).toBe(false);
    expect(await docs.save('big', doc('x'.repeat(2000)))).toMatchObject({ reason: 'quota', quotaBytes: 1500 });
    expect(await docs.open('nothing-here')).toEqual({ ok: false, reason: 'missing' });

    account.lock();
    expect(docs.ready()).toBe(false);
    expect(await docs.save('local-1', doc('text'))).toEqual({ ok: false, reason: 'locked' });
    expect(await docs.list()).toEqual({ ok: false, reason: 'locked' });
    expect(docs.linked('local-1')).toBeNull();
  });

  it('reports the document limit for a new document and still saves those already there', async () => {
    const server = accountTestServer({ now: NOW, env: { ACCOUNT_DOCUMENT_LIMIT: '1' } });
    const { docs } = await device(server);
    expect(await docs.save('local-1', doc('first'))).toEqual({ ok: true, revision: 1 });
    expect(await docs.save('local-2', doc('second'))).toEqual({ ok: false, reason: 'document_limit', documentLimit: 1 });
    expect(docs.linked('local-2')).toBeNull();
    expect(await docs.save('local-1', doc('first again'))).toEqual({ ok: true, revision: 2 });
  });

  it('tells being rate-limited apart from a service that cannot be reached', async () => {
    let allowed = true;
    const server = accountTestServer({ now: NOW, limiter: { allow: async () => allowed } });
    const { docs } = await device(server);
    expect(await docs.save('local-1', doc('first'))).toEqual({ ok: true, revision: 1 });
    allowed = false;
    expect(await docs.save('local-1', doc('second'))).toEqual({ ok: false, reason: 'rate_limited' });
    expect(await docs.list()).toEqual({ ok: false, reason: 'rate_limited' });
    expect(await docs.open('local-1')).toEqual({ ok: false, reason: 'rate_limited' });
    // Nothing was lost: the save goes through once requests are allowed again.
    allowed = true;
    expect(await docs.save('local-1', doc('second'))).toEqual({ ok: true, revision: 2 });
  });

  it('deletes an account document and asks before a later save puts it back (#593)', async () => {
    const server = accountTestServer({ now: NOW });
    const { docs } = await device(server);
    expect(await docs.save('local-1', doc('first'))).toEqual({ ok: true, revision: 1 });
    expect(await docs.save('local-2', doc('second'))).toEqual({ ok: true, revision: 1 });
    const listed = await docs.list();
    if (!listed.ok) throw new Error('not listed');
    expect(await docs.delete('local-1', 1, listed.keyId)).toEqual({ ok: true });
    const after = await docs.list();
    expect(after.ok && after.docs.map((entry) => entry.id)).toEqual(['local-2']);
    expect(after.ok && after.usedBytes).toBeLessThan(listed.usedBytes);

    // The local document keeps its link; only a deliberate save makes the account copy again.
    expect(docs.linked('local-1')).toEqual({ accountId: 'local-1', revision: 1 });
    const asks = { ok: false, reason: 'conflict', current: null, deletedRevision: 1, keyId: listed.keyId };
    expect(await docs.save('local-1', doc('again'))).toEqual(asks);
    expect(await docs.save('local-1', doc('again'))).toEqual(asks);
    expect(await docs.save('local-1', doc('again'), { revision: 1, keyId: listed.keyId })).toEqual({ ok: true, revision: 2 });
    expect(await docs.save('local-1', doc('and again'))).toEqual({ ok: true, revision: 3 });
    expect(await docs.save('local-2', doc('second again'))).toEqual({ ok: true, revision: 2 });
  });

  it('asks the server again when another device made the deleted document anew', async () => {
    const server = accountTestServer({ now: NOW });
    const laptop = await device(server);
    const phone = await device(server, laptop.recoveryCode);
    const keyId = laptop.account.unlocked!.keyId;
    await laptop.docs.save('local-1', doc('first'));
    phone.docs.link('phone-copy', 'local-1', 1, keyId);
    expect(await laptop.docs.delete('local-1', 1, keyId)).toEqual({ ok: true });
    expect(await phone.docs.save('phone-copy', doc('from the phone'), { revision: 1, keyId })).toEqual({ ok: true, revision: 2 });
    expect(await laptop.docs.save('local-1', doc('again'), { revision: 1, keyId })).toEqual({ ok: false, reason: 'conflict', current: 2, keyId });
    // Now it asks about the phone's copy, not about a deleted one.
    expect(await laptop.docs.save('local-1', doc('again'))).toEqual({ ok: false, reason: 'conflict', current: 2, keyId });
  });

  it('asks before bringing back a document that another device deleted (#616)', async () => {
    const server = accountTestServer({ now: NOW });
    const laptop = await device(server);
    const phone = await device(server, laptop.recoveryCode);
    const keyId = laptop.account.unlocked!.keyId;
    await laptop.docs.save('local-1', doc('first'));
    // Both devices are at the revision the phone is about to delete.
    phone.docs.link('phone-copy', 'local-1', 1, keyId);
    expect(await phone.docs.delete('local-1', 1, keyId)).toEqual({ ok: true });
    const asks = { ok: false, reason: 'conflict', current: null, deletedRevision: 1, keyId };
    expect(await laptop.docs.save('local-1', doc('again'))).toEqual(asks);
    expect(await laptop.docs.save('local-1', doc('again'))).toEqual(asks);
    // Replacing what was once a newer copy is not a choice to bring a deleted one back.
    expect(await laptop.docs.save('local-1', doc('again'), { revision: 1, keyId, replace: true })).toEqual(asks);
    expect(await laptop.docs.list()).toMatchObject({ ok: true, docs: [] });
    expect(await laptop.docs.save('local-1', doc('again'), { revision: 1, keyId })).toEqual({ ok: true, revision: 2 });
    expect(await laptop.docs.save('local-1', doc('and again'))).toEqual({ ok: true, revision: 3 });

    // A device that kept no link for the document (its save's answer was lost, say) asks too.
    expect(await laptop.docs.delete('local-1', 3, keyId)).toEqual({ ok: true });
    const unlinked = await device(server, laptop.recoveryCode);
    expect(await unlinked.docs.save('local-1', doc('unlinked'))).toEqual({ ok: false, reason: 'conflict', current: null, deletedRevision: 3, keyId });
    expect(await unlinked.docs.list()).toMatchObject({ ok: true, docs: [] });
    expect(await unlinked.docs.save('local-1', doc('unlinked'), { revision: 3, keyId })).toEqual({ ok: true, revision: 4 });
  });

  it('refuses to delete a newer copy, tells a deleted one apart, and says why a delete failed', async () => {
    let allowed = true;
    let answer: 'server' | 'lost' | 'offline' = 'server';
    const server = accountTestServer({ now: NOW, limiter: { allow: async () => allowed } });
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (answer === 'offline') throw new TypeError('Failed to fetch');
      const response = await server.fetch(input, init);
      if (answer === 'lost') throw new TypeError('Failed to fetch');
      return response;
    }) as typeof server.fetch;
    const { account, docs } = await device({ ...server, fetch });
    const keyId = account.unlocked!.keyId;
    await docs.save('local-1', doc('first'));
    await docs.save('local-1', doc('second'));
    expect(await docs.delete('local-1', 1, keyId)).toEqual({ ok: false, reason: 'conflict' });
    expect(await docs.delete('never-there', 1, keyId)).toEqual({ ok: false, reason: 'missing' });
    // The list was read from an account this page is no longer on.
    expect(await docs.delete('local-1', 2, 'mk_other')).toEqual({ ok: false, reason: 'locked' });
    allowed = false;
    expect(await docs.delete('local-1', 2, keyId)).toEqual({ ok: false, reason: 'rate_limited' });
    allowed = true;
    answer = 'offline';
    expect(await docs.delete('local-1', 2, keyId)).toEqual({ ok: false, reason: 'failed' });
    answer = 'server';
    expect(await docs.save('local-1', doc('third'))).toEqual({ ok: true, revision: 3 });

    // The delete lands but its answer is lost: trying again finds it deleted, and a save still asks.
    answer = 'lost';
    expect(await docs.delete('local-1', 3, keyId)).toEqual({ ok: false, reason: 'failed' });
    answer = 'server';
    expect(await docs.delete('local-1', 3, keyId)).toEqual({ ok: false, reason: 'missing' });
    expect(await docs.save('local-1', doc('fourth'))).toMatchObject({ reason: 'conflict', current: null });
    account.lock();
    expect(await docs.delete('local-1', 3, keyId)).toEqual({ ok: false, reason: 'locked' });
  });

  it('asks before putting a document back when only the next list shows that the delete landed', async () => {
    let answer: 'server' | 'lost' | 'offline' = 'server';
    const server = accountTestServer({ now: NOW });
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (answer === 'offline') throw new TypeError('Failed to fetch');
      const response = await server.fetch(input, init);
      if (answer === 'lost') throw new TypeError('Failed to fetch');
      return response;
    }) as typeof server.fetch;
    const { account, docs } = await device({ ...server, fetch });
    const keyId = account.unlocked!.keyId;
    await docs.save('local-1', doc('first'));

    // A delete that never arrived leaves the document and its link as they were.
    answer = 'offline';
    expect(await docs.delete('local-1', 1, keyId)).toEqual({ ok: false, reason: 'failed' });
    answer = 'server';
    expect(await docs.list()).toMatchObject({ ok: true, docs: [{ id: 'local-1', revision: 1 }] });
    expect(await docs.save('local-1', doc('second'))).toEqual({ ok: true, revision: 2 });

    answer = 'lost';
    expect(await docs.delete('local-1', 2, keyId)).toEqual({ ok: false, reason: 'failed' });
    answer = 'server';
    expect(await docs.list()).toMatchObject({ ok: true, docs: [] });
    expect(await docs.save('local-1', doc('third'))).toEqual({ ok: false, reason: 'conflict', current: null, deletedRevision: 2, keyId });
    expect(await docs.list()).toMatchObject({ ok: true, docs: [] });
  });

  it('keeps links on this page when storage cannot be written', async () => {
    const server = accountTestServer({ now: NOW });
    const laptop = await device(server);
    expect(await laptop.docs.save('local-1', doc('first'))).toEqual({ ok: true, revision: 1 });
    const full = { getItem: () => null, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } };
    const phone = await device(server, laptop.recoveryCode, full);
    phone.docs.link('phone-copy', 'local-1', 1, phone.account.unlocked!.keyId);
    expect(phone.docs.linked('phone-copy')).toEqual({ accountId: 'local-1', revision: 1 });
    // The save updates the opened account document instead of making a new one.
    expect(await phone.docs.save('phone-copy', doc('edited'))).toEqual({ ok: true, revision: 2 });
    const listed = await phone.docs.list();
    expect(listed.ok && listed.docs.map((entry) => entry.id)).toEqual(['local-1']);
    // So is the mark that this browser deleted it.
    expect(await phone.docs.delete('local-1', 2, phone.account.unlocked!.keyId)).toEqual({ ok: true });
    expect(await phone.docs.save('phone-copy', doc('edited'))).toMatchObject({ reason: 'conflict', current: null, deletedRevision: 2 });
  });

  it('records a save that completes after the page switched accounts under the account that made it', async () => {
    const server = accountTestServer({ now: NOW });
    let release = () => {};
    let held = () => {};
    let hold = false;
    const fetch: typeof server.fetch = async (input, init) => {
      const response = await server.fetch(input, init);
      if (hold && init?.method === 'PUT' && String(input).includes('/account/docs/')) {
        hold = false;
        const answer = new Promise<void>((resolve) => (release = resolve));
        held();
        await answer;
      }
      return response;
    };
    let user = 'user_a';
    let token: string | null = null;
    const signIn: SignInProvider = {
      token: async () => token,
      signedIn: () => token !== null,
      signIn: async () => ((token = await testToken(user, NOW)), true),
      signOut: async () => void (token = null),
    };
    const account = new Account(signIn, TEST_API, fetch);
    const docs = accountDocuments(account, memoryStorage());
    const setUp = async () => {
      await account.signInAndLoad();
      await account.finishSetUp(await account.startSetUp());
      return account.unlocked!.keyId;
    };
    const keyA = await setUp();
    expect(await docs.save('local-1', doc('first'))).toEqual({ ok: true, revision: 1 });

    // A's second save reaches the server, but its answer arrives after the page moved to B.
    hold = true;
    const reached = new Promise<void>((resolve) => (held = resolve));
    const late = docs.save('local-1', doc('second'));
    await reached;
    account.lock();
    await account.signOut();
    user = 'user_b';
    const keyB = await setUp();
    expect(keyB).not.toBe(keyA);
    release();
    expect(await late).toEqual({ ok: true, revision: 2 });

    // B has no link for local-1: its first save makes B's own document at revision 1.
    expect(docs.linked('local-1')).toBeNull();
    expect(await docs.save('local-1', doc('b text'))).toEqual({ ok: true, revision: 1 });
    // A replace chosen for A's conflict is refused once the page is on B.
    expect(await docs.save('local-1', doc('b text'), { revision: 2, keyId: keyA })).toEqual({ ok: false, reason: 'locked' });
    expect(await server.store.keys('user_b')).toHaveLength(1);
  });
});

describe('replacing the master key (#447)', () => {
  it('keeps the account unlocked after a transient network failure in list and open', async () => {
    const server = accountTestServer({ now: NOW, env: { ACCOUNT_QUOTA_BYTES: '20000' } });
    let offline = false;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (offline) throw new TypeError('Offline');
      return server.fetch(input, init);
    }) as typeof server.fetch;
    const laptop = await device({ ...server, fetch });
    await laptop.docs.save('local-1', doc('first'));
    offline = true;
    expect(await laptop.docs.list()).toEqual({ ok: false, reason: 'failed' });
    expect(laptop.account.state.kind).toBe('unlocked');
    expect(await laptop.docs.open('local-1')).toEqual({ ok: false, reason: 'failed' });
    expect(laptop.account.state.kind).toBe('unlocked');
    offline = false;
    expect(await laptop.docs.open('local-1')).toMatchObject({ ok: true, content: doc('first') });
  });

  it('locks and discards the pending replacement if another device rotated first', async () => {
    const server = accountTestServer({ now: NOW, env: { ACCOUNT_QUOTA_BYTES: '20000' } });
    const laptop = await device(server);
    const phone = await device(server, laptop.recoveryCode);
    await laptop.docs.save('local-1', doc('first'));
    const lost = await laptop.account.startRecoveryReplacement();
    const won = await phone.account.startRecoveryReplacement();
    await phone.account.finishRecoveryReplacement(won);
    await expect(laptop.account.finishRecoveryReplacement(lost)).rejects.toMatchObject({ keyId: won.keyId });
    expect(laptop.account.state.kind).toBe('locked');
    expect(laptop.account.unlocked).toBeNull();
    await laptop.account.unlock('recovery-code', won.recoveryCode);
    const next = await laptop.account.startRecoveryReplacement();
    expect(next.fromKeyId).toBe(won.keyId);
    expect(next.keyId).not.toBe(lost.keyId);
  });

  it('locks a revoked key even when the conflict refresh cannot reach the server', async () => {
    const server = accountTestServer({ now: NOW, env: { ACCOUNT_QUOTA_BYTES: '20000' } });
    let failRefresh = false, reads = 0;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (failRefresh && ++reads > 1) throw new TypeError('Offline after conflict');
      return server.fetch(input, init);
    }) as typeof server.fetch;
    const laptop = await device({ ...server, fetch });
    const phone = await device(server, laptop.recoveryCode);
    const lost = await laptop.account.startRecoveryReplacement();
    const won = await phone.account.startRecoveryReplacement();
    await phone.account.finishRecoveryReplacement(won);
    failRefresh = true;
    await expect(laptop.account.finishRecoveryReplacement(lost)).rejects.toMatchObject({ keyId: won.keyId });
    expect(reads).toBe(2);
    expect(laptop.account.state.kind).toBe('locked');
    expect(laptop.account.unlocked).toBeNull();
    failRefresh = false;
    await laptop.account.unlock('recovery-code', won.recoveryCode);
    expect(laptop.account.state.kind).toBe('unlocked');
    expect(laptop.account.unlocked!.keyId).toBe(won.keyId);
  });

  it('locks other pages that still hold the old key, and keeps every device\'s links', async () => {
    const server = accountTestServer({ now: NOW, env: { ACCOUNT_QUOTA_BYTES: '20000' } });
    const laptopStorage = memoryStorage();
    const laptop = await device(server, undefined, laptopStorage);
    expect(await laptop.docs.save('local-1', doc('first'))).toEqual({ ok: true, revision: 1 });
    const phone = await device(server, laptop.recoveryCode);
    const opened = await phone.docs.open('local-1');
    if (!opened.ok) throw new Error(opened.reason);
    phone.docs.link('phone-copy', 'local-1', 1, opened.keyId);
    expect(await phone.docs.save('phone-copy', doc('from the phone'))).toEqual({ ok: true, revision: 2 });
    expect(await laptop.docs.save('local-1', doc('laptop'))).toMatchObject({ reason: 'conflict', current: 2 });

    const oldKeyId = laptop.account.unlocked!.keyId;
    const replacement = await laptop.account.startRecoveryReplacement();
    // Asked again before it is stored, the same code comes back.
    expect((await laptop.account.startRecoveryReplacement()).recoveryCode).toBe(replacement.recoveryCode);
    await laptop.account.finishRecoveryReplacement(replacement);
    expect(laptop.account.state).toEqual({ kind: 'unlocked', methods: ['recovery-code'] });
    expect(laptop.account.unlocked!.keyId).not.toBe(oldKeyId);

    // The phone still holds the old key: its save is refused, and the page locks.
    expect(phone.account.state.kind).toBe('unlocked');
    expect(await phone.docs.save('phone-copy', doc('stale key'))).toEqual({ ok: false, reason: 'locked' });
    expect(phone.account.state.kind).toBe('locked');
    expect(phone.account.unlocked).toBeNull();
    await expect(phone.account.unlock('recovery-code', laptop.recoveryCode)).rejects.toThrow();
    await phone.account.unlock('recovery-code', replacement.recoveryCode);

    // Both devices' links outlive the new key id: saves continue where each device left off.
    expect(phone.docs.linked('phone-copy')).toEqual({ accountId: 'local-1', revision: 2 });
    expect(await phone.docs.save('phone-copy', doc('phone again'))).toEqual({ ok: true, revision: 3 });
    expect(laptop.docs.linked('local-1')).toEqual({ accountId: 'local-1', revision: 1 });
    const keyId = laptop.account.unlocked!.keyId;
    expect(await laptop.docs.save('local-1', doc('laptop'))).toEqual({ ok: false, reason: 'conflict', current: 3, keyId });
    expect(Object.keys(JSON.parse(laptopStorage.getItem('typebridge.accountLinks.v1')!))).toEqual([oldKeyId]);
  });

  it('locks a page whose list or open no longer decrypts because another device replaced the key', async () => {
    const server = accountTestServer({ now: NOW, env: { ACCOUNT_QUOTA_BYTES: '20000' } });
    const laptop = await device(server);
    await laptop.docs.save('local-1', doc('first'));
    const phone = await device(server, laptop.recoveryCode);
    await laptop.account.replaceRecoveryCode('0000-0000-0000-0000-0000-0000-0000-0000');
    expect(await phone.docs.list()).toEqual({ ok: false, reason: 'locked' });
    expect(phone.account.state.kind).toBe('locked');
    await phone.account.unlock('recovery-code', '0000-0000-0000-0000-0000-0000-0000-0000');
    const other = await device(server, '0000-0000-0000-0000-0000-0000-0000-0000');
    await laptop.account.replaceRecoveryCode('1111-1111-1111-1111-1111-1111-1111-1111');
    expect(await other.docs.open('local-1')).toEqual({ ok: false, reason: 'locked' });
    expect(other.account.state.kind).toBe('locked');
  });

  it('keeps a replacement whose answer was lost, and uses it on the next refresh', async () => {
    const server = accountTestServer({ now: NOW, env: { ACCOUNT_QUOTA_BYTES: '20000' } });
    let lose = false;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await server.fetch(input, init);
      if (lose && init?.method === 'POST') {
        lose = false;
        throw new TypeError('Lost answer');
      }
      return response;
    }) as typeof server.fetch;
    const laptop = await device({ ...server, fetch });
    await laptop.docs.save('local-1', doc('first'));
    const replacement = await laptop.account.startRecoveryReplacement();
    lose = true;
    await expect(laptop.account.finishRecoveryReplacement(replacement)).rejects.toThrow('Lost answer');
    // The page keeps the replacement: the same code is offered again, and a refresh adopts it.
    expect((await laptop.account.startRecoveryReplacement()).recoveryCode).toBe(replacement.recoveryCode);
    await laptop.account.refresh();
    expect(laptop.account.state.kind).toBe('unlocked');
    expect(laptop.account.unlocked!.keyId).toBe(replacement.keyId);
    expect(await laptop.docs.open('local-1')).toMatchObject({ ok: true, content: doc('first') });
  });
});
