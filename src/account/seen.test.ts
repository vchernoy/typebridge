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

for (const choice of ['accept', 'replace'] as const) {
  for (const blocked of [false, true]) {
    it(`invalidates newer local links after ${choice} of a restored revision; blocked storage=${blocked} (#662)`, async () => {
      const server = accountTestServer({ now: NOW });
      const kept = memoryStorage();
      let denyWrites = false;
      const storage = { getItem: kept.getItem, setItem: (key: string, value: string) => {
        if (denyWrites) throw new Error('Storage unavailable');
        kept.setItem(key, value);
      } };
      const { docs, keyId, recoveryCode } = await device(server, undefined, storage);
      await docs.save('original', doc('revision one'));
      const restore = server.backUp();
      await docs.save('original', doc('revision two'));
      docs.link('second-copy', 'original', 2, keyId);
      await docs.save('original', doc('revision three'));
      docs.link('unrelated-copy', 'unrelated', 9, keyId);
      docs.link('foreign-copy', 'original', 9, 'another-account-key');
      restore();
      denyWrites = blocked;

      if (choice === 'accept') docs.acceptStale('original', 1, keyId);
      docs.link('restored-copy', 'original', 1, keyId);
      const base = choice === 'replace' ? { revision: 1, keyId, replace: true as const } : undefined;
      expect(await docs.save('restored-copy', doc('new history two'), base)).toEqual({ ok: true, revision: 2 });
      // A previous revision 2 must not silently overwrite this different revision 2.
      expect(docs.linked('second-copy')).toEqual({ accountId: 'original', revision: 0 });
      expect(await docs.save('second-copy', doc('old history two'))).toMatchObject({ ok: false, reason: 'conflict', current: 2 });
      expect(await docs.save('restored-copy', doc('new history three'))).toEqual({ ok: true, revision: 3 });
      expect(docs.linked('original')).toEqual({ accountId: 'original', revision: 0 });
      expect(await docs.save('original', doc('old history three'))).toMatchObject({ ok: false, reason: 'conflict', current: 3 });
      expect(await docs.open('original')).toMatchObject({ ok: true, content: doc('new history three') });
      expect(docs.linked('unrelated-copy')).toEqual({ accountId: 'unrelated', revision: 9 });
      expect(JSON.parse(kept.getItem('typebridge.accountLinks.v1')!)['another-account-key']['foreign-copy']).toEqual({ accountId: 'original', revision: 9 });
      if (!blocked) {
        const reopened = await device(server, recoveryCode, storage);
        expect(reopened.docs.linked('original')).toEqual({ accountId: 'original', revision: 0 });
      }
    });
  }
}

it('invalidates old links even when the confirmed replacement lands but its answer is lost (#662)', async () => {
  const server = accountTestServer({ now: NOW });
  let loseAnswer = false;
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await server.fetch(input, init);
    if (loseAnswer && init?.method === 'PUT' && response.ok) {
      loseAnswer = false;
      throw new TypeError('Lost answer');
    }
    return response;
  }) as typeof server.fetch;
  const { docs, keyId } = await device({ fetch });
  await docs.save('original', doc('first'));
  const restore = server.backUp();
  await docs.save('original', doc('second'));
  docs.link('second-copy', 'original', 2, keyId);
  restore();
  docs.link('restored-copy', 'original', 1, keyId);
  loseAnswer = true;
  expect(await docs.save('restored-copy', doc('replacement'), { revision: 1, keyId, replace: true })).toMatchObject({ ok: false, reason: 'failed' });
  expect((await server.store.list('user_a'))[0]?.revision).toBe(2);
  expect(await docs.save('second-copy', doc('must not overwrite'))).toMatchObject({ ok: false, reason: 'conflict', current: 2 });
  expect(await docs.open('original')).toMatchObject({ ok: true, content: doc('replacement') });
});

it('retires newer links kept only in memory when link storage cannot be read or written (#662)', async () => {
  const server = accountTestServer({ now: NOW });
  const blocked = { getItem: () => { throw new Error('Blocked'); }, setItem: () => { throw new Error('Blocked'); } };
  const { docs, keyId } = await device(server, undefined, blocked);
  await docs.save('original', doc('one'));
  const restore = server.backUp();
  await docs.save('original', doc('two'));
  restore();
  docs.acceptStale('original', 1, keyId);
  docs.link('restored-copy', 'original', 1, keyId);
  expect(await docs.save('restored-copy', doc('new two'))).toEqual({ ok: true, revision: 2 });
  expect(await docs.save('original', doc('old two'))).toMatchObject({ ok: false, reason: 'conflict', current: 2 });
});

it('does not revive an invalidated deleted link when a confirmed replacement conflicts (#662)', async () => {
  const server = accountTestServer({ now: NOW });
  const laptop = await device(server);
  await laptop.docs.save('original', doc('one'));
  const restore = server.backUp();
  await laptop.docs.save('original', doc('two'));
  await laptop.docs.save('original', doc('three'));
  await laptop.docs.delete('original', 3, laptop.keyId);
  restore();
  const phone = await device(server, laptop.recoveryCode);
  phone.docs.link('phone', 'original', 1, phone.keyId);
  await phone.docs.save('phone', doc('new two'));
  await phone.docs.save('phone', doc('new three'));
  expect(await laptop.docs.save('original', doc('late replacement'), { revision: 1, keyId: laptop.keyId, replace: true })).toMatchObject({ ok: false, reason: 'conflict', current: 3 });
  expect(await laptop.docs.save('original', doc('must still ask'))).toMatchObject({ ok: false, reason: 'conflict', current: 3 });
  expect(await phone.docs.open('original')).toMatchObject({ ok: true, content: doc('new three') });
});

it('ignores damaged unrelated link entries while retiring valid newer links (#662)', async () => {
  const server = accountTestServer({ now: NOW });
  const storage = memoryStorage();
  const { docs, keyId } = await device(server, undefined, storage);
  await docs.save('original', doc('one'));
  const restore = server.backUp();
  await docs.save('original', doc('two'));
  const records = JSON.parse(storage.getItem('typebridge.accountLinks.v1')!);
  records[keyId].broken = null;
  records[keyId].number = 7;
  storage.setItem('typebridge.accountLinks.v1', JSON.stringify(records));
  restore();
  docs.acceptStale('original', 1, keyId);
  docs.link('restored-copy', 'original', 1, keyId);
  expect(await docs.save('restored-copy', doc('new two'))).toEqual({ ok: true, revision: 2 });
  expect(await docs.save('original', doc('old two'))).toMatchObject({ ok: false, reason: 'conflict', current: 2 });
});

it('refuses a save from another device whose revision a restore discarded, after the counter caught up (#662)', async () => {
  const server = accountTestServer({ now: NOW });
  const laptopStorage = memoryStorage();
  const laptop = await device(server, undefined, laptopStorage);
  expect(await laptop.docs.save('original', doc('revision one'))).toEqual({ ok: true, revision: 1 });
  const restore = server.backUp();
  await laptop.docs.save('original', doc('revision two'));
  expect(await laptop.docs.save('original', doc('revision three'))).toEqual({ ok: true, revision: 3 });
  // The link names the exact stored revision, not only its number.
  expect(JSON.parse(laptopStorage.getItem('typebridge.accountLinks.v1')!)[laptop.keyId].original).toEqual({ accountId: 'original', revision: 3, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
  restore();

  // A phone, which never saw revisions 2 and 3, opens the restored revision 1 and saves twice.
  const phone = await device(server, laptop.recoveryCode);
  expect(await phone.docs.open('original')).toMatchObject({ ok: true, revision: 1, content: doc('revision one') });
  phone.docs.link('phone-copy', 'original', 1, phone.keyId);
  await phone.docs.save('phone-copy', doc('phone two'));
  expect(await phone.docs.save('phone-copy', doc('phone three'))).toEqual({ ok: true, revision: 3 });

  // The laptop's revision 3 is of the discarded history: it asks instead of overwriting.
  expect(await laptop.docs.save('original', doc('laptop four'))).toEqual({ ok: false, reason: 'conflict', current: 3, keyId: laptop.keyId });
  expect(await phone.docs.open('original')).toMatchObject({ ok: true, revision: 3, content: doc('phone three') });
  // Replacing on purpose writes on top of the revision the conflict named.
  expect(await laptop.docs.save('original', doc('laptop four'), { revision: 3, keyId: laptop.keyId, replace: true })).toEqual({ ok: true, revision: 4 });
  // And now the phone's revision 3 is the one that is out of date.
  expect(await phone.docs.save('phone-copy', doc('phone four'))).toMatchObject({ ok: false, reason: 'conflict', current: 4 });
});

it('saves links made before fingerprints as before, and fences them from the next save on (#662)', async () => {
  const server = accountTestServer({ now: NOW });
  const storage = memoryStorage();
  const { docs, keyId } = await device(server, undefined, storage);
  await docs.save('original', doc('one'));
  storage.items.set('typebridge.accountLinks.v1', JSON.stringify({ [keyId]: { original: { accountId: 'original', revision: 1 } } }));
  expect(await docs.save('original', doc('two'))).toEqual({ ok: true, revision: 2 });
  expect(JSON.parse(storage.getItem('typebridge.accountLinks.v1')!)[keyId].original.fingerprint).toMatch(/^[a-f0-9]{64}$/);
});

it('saves again a document that was opened and then deleted on this page (#662)', async () => {
  const server = accountTestServer({ now: NOW });
  const { docs, keyId } = await device(server);
  await docs.save('original', doc('one'));
  // Opening caches the fingerprint of revision 1 on this page.
  expect(await docs.open('original')).toMatchObject({ ok: true, revision: 1 });
  docs.link('copy', 'original', 1, keyId);
  expect(await docs.delete('original', 1, keyId)).toEqual({ ok: true });
  // The next save asks; Save again recreates it from the deleted revision.
  expect(await docs.save('copy', doc('back'))).toMatchObject({ ok: false, reason: 'conflict', current: null, deletedRevision: 1 });
  expect(await docs.save('copy', doc('back'), { revision: 1, keyId })).toEqual({ ok: true, revision: 2 });
  expect(await docs.open('original')).toMatchObject({ ok: true, revision: 2, content: doc('back') });
  // The recreated document is fenced from here on.
  expect(await docs.save('copy', doc('three'))).toEqual({ ok: true, revision: 3 });
});
