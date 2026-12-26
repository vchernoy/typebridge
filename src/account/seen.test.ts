import { describe, expect, it } from 'vitest';
import { accountTestServer, TEST_API, testToken } from '../../server/src/test-account-server';
import { Account } from './account';
import { accountDocuments } from './documents';
import { ACCOUNT_SEEN_STORAGE } from './seen';
import type { SignInProvider } from './sign-in';

const NOW = Date.UTC(2026, 11, 26, 12);
const doc = (text: string) => ({ title: 'Заметки', text, format: 'markdown' as const });

function memoryStorage() {
  const items = new Map<string, string>();
  return { items, getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
}

/** A device of user_a; without `code` it sets the account up. */
async function device(server: { fetch: typeof fetch }, code?: string, storage: Pick<Storage, 'getItem' | 'setItem'> = memoryStorage()) {
  let token: string | null = null;
  const signIn: SignInProvider = {
    token: async () => token,
    signedIn: () => token !== null,
    signIn: async () => ((token = await testToken('user_a', NOW)), true),
    signOut: async () => void (token = null),
  };
  const account = new Account(signIn, TEST_API, server.fetch);
  await account.signInAndLoad();
  let recoveryCode = code;
  if (code) await account.unlock('recovery-code', code);
  else {
    const pending = await account.startSetUp();
    await account.finishSetUp(pending);
    recoveryCode = pending.recoveryCode;
  }
  return { docs: accountDocuments(account, storage), keyId: account.unlocked!.keyId, recoveryCode: recoveryCode! };
}

/** What the list says about each document: its id, revision and, if any, why it is out of date. */
async function listed(docs: ReturnType<typeof accountDocuments>) {
  const result = await docs.list();
  if (!result.ok) throw new Error(result.reason);
  return result.docs.map(({ id, revision, stale }) => (stale ? { id, revision, stale } : { id, revision }));
}

describe('newest revisions seen (#446)', () => {
  it('notices an older copy in the list and on opening, until the person accepts it', async () => {
    const server = accountTestServer({ now: NOW });
    const { docs, keyId, recoveryCode } = await device(server);
    await docs.save('local-1', doc('first'));
    const restore = server.backUp();
    await docs.save('local-1', doc('second'));
    await docs.save('local-1', doc('third'));
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 3 }]);
    restore();

    const stale = { seen: 3 };
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 1, stale }]);
    expect(await docs.open('local-1')).toMatchObject({ ok: true, revision: 1, content: doc('first'), stale });
    // Looking, or closing the question, changes nothing.
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 1, stale }]);
    docs.acceptStale('local-1', 1, keyId);
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 1 }]);
    expect(await docs.open('local-1')).not.toHaveProperty('stale');

    // A device that never saw the newer revisions has nothing to compare with.
    expect(await listed((await device(server, recoveryCode)).docs)).toEqual([{ id: 'local-1', revision: 1 }]);
  });

  it('remembers revisions that were only listed or opened here', async () => {
    const server = accountTestServer({ now: NOW });
    const laptop = await device(server);
    const phone = await device(server, laptop.recoveryCode);
    const tablet = await device(server, laptop.recoveryCode);
    await laptop.docs.save('local-1', doc('first'));
    const restore = server.backUp();
    await laptop.docs.save('local-1', doc('second'));
    await phone.docs.list();
    await tablet.docs.open('local-1');
    restore();
    for (const { docs } of [phone, tablet]) expect(await docs.open('local-1')).toMatchObject({ revision: 1, stale: { seen: 2 } });
  });

  it('notices a deleted document that comes back, but not one that was made again', async () => {
    const server = accountTestServer({ now: NOW });
    const { docs, keyId, recoveryCode } = await device(server);
    const phone = await device(server, recoveryCode);
    await docs.save('local-1', doc('first'));
    const restore = server.backUp();
    expect(await docs.delete('local-1', 1, keyId)).toEqual({ ok: true });
    restore();
    const stale = { seen: 1, deleted: true };
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 1, stale }]);
    expect(await docs.open('local-1')).toMatchObject({ ok: true, stale });
    docs.acceptStale('local-1', 1, keyId);
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 1 }]);

    // Made again on another device: it continues above the deleted revision.
    await docs.delete('local-1', 1, keyId);
    expect(await phone.docs.save('local-1', doc('again'), { revision: 1, keyId })).toEqual({ ok: true, revision: 2 });
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 2 }]);
    // Made again here.
    await docs.delete('local-1', 2, keyId);
    expect(await docs.save('local-1', doc('here'), { revision: 2, keyId })).toEqual({ ok: true, revision: 3 });
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 3 }]);
  });

  it('does not call a document deleted when it was made again after a restored older copy was deleted', async () => {
    const server = accountTestServer({ now: NOW });
    const { docs, keyId, recoveryCode } = await device(server);
    const phone = await device(server, recoveryCode);
    await docs.save('local-1', doc('first'));
    const restore = server.backUp();
    await docs.save('local-1', doc('second'));
    await docs.save('local-1', doc('third'));
    restore();
    const restoreAgain = server.backUp();
    expect(await docs.delete('local-1', 1, keyId)).toEqual({ ok: true });
    // Deleted at 1, not at the 3 seen earlier: the copy at 1 is out of date, a new one at 2 is not.
    restoreAgain();
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 1, stale: { seen: 1, deleted: true } }]);
    await docs.delete('local-1', 1, keyId);
    expect(await phone.docs.save('local-1', doc('again'), { revision: 1, keyId })).toEqual({ ok: true, revision: 2 });
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 2 }]);
  });

  it('still warns when another device had deleted a newer revision than the one deleted here', async () => {
    const server = accountTestServer({ now: NOW });
    const { docs, keyId, recoveryCode } = await device(server);
    const phone = await device(server, recoveryCode);
    await docs.save('local-1', doc('first'));
    await docs.save('local-1', doc('second'));
    const restore = server.backUp();
    expect(await phone.docs.delete('local-1', 2, keyId)).toEqual({ ok: true });
    // From a list that was read before the second save.
    expect(await docs.delete('local-1', 1, keyId)).toEqual({ ok: false, reason: 'missing' });
    restore();
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 2, stale: { seen: 2, deleted: true } }]);
  });

  it('still warns about that newer revision when the delete here got no answer', async () => {
    const server = accountTestServer({ now: NOW });
    let offline = false;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (offline && init?.method === 'DELETE') throw new TypeError('offline');
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { docs, keyId, recoveryCode } = await device({ fetch });
    const phone = await device(server, recoveryCode);
    await docs.save('local-1', doc('first'));
    await docs.save('local-1', doc('second'));
    const restore = server.backUp();
    expect(await phone.docs.delete('local-1', 2, keyId)).toEqual({ ok: true });
    offline = true;
    expect(await docs.delete('local-1', 1, keyId)).toMatchObject({ ok: false });
    expect(await listed(docs)).toEqual([]);
    restore();
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 2, stale: { seen: 2, deleted: true } }]);
  });

  it('does not call a document deleted when it was made again before the answer to the delete came', async () => {
    const server = accountTestServer({ now: NOW });
    let hold: Promise<void> | null = null;
    let landed = () => {};
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await server.fetch(input, init);
      if (init?.method === 'DELETE' && hold) {
        landed();
        await hold;
      }
      return response;
    }) as typeof globalThis.fetch;
    const { docs, keyId, recoveryCode } = await device({ fetch });
    const phone = await device(server, recoveryCode);
    await docs.save('local-1', doc('first'));
    let release = () => {};
    hold = new Promise((resolve) => (release = resolve));
    const deleted = new Promise<void>((resolve) => (landed = resolve));
    const slowDelete = docs.delete('local-1', 1, keyId);
    await deleted;
    expect(await phone.docs.save('local-1', doc('again'), { revision: 1, keyId })).toEqual({ ok: true, revision: 2 });
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 2 }]);
    release();
    expect(await slowDelete).toEqual({ ok: true });
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 2 }]);
  });

  it('does not take a revision from a number the server only claims', async () => {
    const server = accountTestServer({ now: NOW });
    let claim = false;
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await server.fetch(input, init);
      if (!claim || !String(input).includes('/account/docs')) return response;
      return new Response((await response.text()).replace(/"revision":\d+/g, '"revision":99'), { status: response.status, headers: response.headers });
    }) as typeof globalThis.fetch;
    const storage = memoryStorage();
    const { docs, keyId } = await device({ fetch }, undefined, storage);
    await docs.save('local-1', doc('first'));
    claim = true;
    expect(await docs.open('local-1')).toEqual({ ok: false, reason: 'unreadable' });
    expect(await docs.list()).toEqual({ ok: false, reason: 'failed' });
    // The save counts as the revision it was sealed as.
    expect(await docs.save('local-1', doc('second'))).toEqual({ ok: true, revision: 2 });
    claim = false;
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 2 }]);
    // Ids and numbers only.
    expect(JSON.parse(storage.items.get(ACCOUNT_SEEN_STORAGE)!)).toEqual({ [keyId]: { 'local-1': { revision: 2 } } });
  });

  it('tells a save conflict with an older account copy from one with a newer copy', async () => {
    const server = accountTestServer({ now: NOW });
    const laptop = await device(server);
    const phone = await device(server, laptop.recoveryCode);
    const { docs, keyId } = laptop;
    await docs.save('local-1', doc('first'));
    const restore = server.backUp();
    await docs.save('local-1', doc('second'));
    await docs.save('local-1', doc('third'));
    restore();
    expect(await docs.save('local-1', doc('fourth'))).toEqual({ ok: false, reason: 'conflict', current: 1, seen: 3, keyId });
    // Replacing it is a choice: this device goes on from there without warnings.
    expect(await docs.save('local-1', doc('fourth'), { revision: 1, keyId, replace: true })).toEqual({ ok: true, revision: 2 });
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 2 }]);

    expect(await phone.docs.open('local-1')).toMatchObject({ revision: 2 });
    phone.docs.link('phone-copy', 'local-1', 2, keyId);
    await phone.docs.save('phone-copy', doc('from the phone'));
    expect(await docs.save('local-1', doc('fifth'))).toEqual({ ok: false, reason: 'conflict', current: 3, keyId });
  });

  it('does not call an answer old because another window saved while it was on its way', async () => {
    const server = accountTestServer({ now: NOW });
    let hold: Promise<void> | null = null;
    let waiting = 0;
    let bothAnswered = () => {};
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await server.fetch(input, init);
      if ((init?.method ?? 'GET') === 'GET' && String(input).includes('/account/docs') && hold) {
        if (++waiting === 2) bothAnswered();
        await hold;
      }
      return response;
    }) as typeof globalThis.fetch;
    const { docs } = await device({ fetch });
    await docs.save('local-1', doc('first'));
    let release = () => {};
    hold = new Promise((resolve) => (release = resolve));
    const answered = new Promise<void>((resolve) => (bothAnswered = resolve));
    const slowList = listed(docs);
    const slowOpen = docs.open('local-1');
    // Both were answered from revision 1 before this save.
    await answered;
    await docs.save('local-1', doc('second'));
    release();
    expect(await slowList).toEqual([{ id: 'local-1', revision: 1 }]);
    expect(await slowOpen).toMatchObject({ ok: true, revision: 1 });
    expect(await slowOpen).not.toHaveProperty('stale');
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 2 }]);
  });

  it('keeps the marks for the page when storage cannot be written, and ignores damaged ones', async () => {
    const server = accountTestServer({ now: NOW });
    const full = { getItem: () => null, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } };
    const { docs, keyId, recoveryCode } = await device(server, undefined, full);
    await docs.save('local-1', doc('first'));
    const restore = server.backUp();
    await docs.save('local-1', doc('second'));
    restore();
    expect(await listed(docs)).toEqual([{ id: 'local-1', revision: 1, stale: { seen: 2 } }]);

    for (const damaged of ['{', '[]', JSON.stringify({ [keyId]: { 'local-1': { revision: '9' } } }), JSON.stringify({ [keyId]: { 'local-1': null } }), JSON.stringify({ [keyId]: null })]) {
      const storage = memoryStorage();
      storage.items.set(ACCOUNT_SEEN_STORAGE, damaged);
      expect(await listed((await device(server, recoveryCode, storage)).docs)).toEqual([{ id: 'local-1', revision: 1 }]);
    }
  });
});
