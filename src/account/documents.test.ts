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
    expect(opened).toEqual({ ok: true, id: 'local-1', revision: 2, content: doc('second') });
    // The phone keeps its copy as another local document, linked to the account one.
    phone.docs.link('phone-copy', 'local-1', 2);
    expect(await phone.docs.save('phone-copy', doc('from the phone'))).toEqual({ ok: true, revision: 3 });

    // The laptop's next save is from revision 2: a conflict, not an overwrite.
    expect(await laptop.docs.save('local-1', doc('laptop again'))).toEqual({ ok: false, reason: 'conflict', current: 3 });
    expect((await laptop.docs.open('local-1')).ok && ((await laptop.docs.open('local-1')) as { content: { text: string } }).content.text).toBe('from the phone');
    // Replacing on purpose writes on top of the current revision.
    expect(await laptop.docs.save('local-1', doc('laptop again'), 3)).toEqual({ ok: true, revision: 4 });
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

  it('keeps links on this page when storage cannot be written', async () => {
    const server = accountTestServer({ now: NOW });
    const laptop = await device(server);
    expect(await laptop.docs.save('local-1', doc('first'))).toEqual({ ok: true, revision: 1 });
    const full = { getItem: () => null, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } };
    const phone = await device(server, laptop.recoveryCode, full);
    phone.docs.link('phone-copy', 'local-1', 1);
    expect(phone.docs.linked('phone-copy')).toEqual({ accountId: 'local-1', revision: 1 });
    // The save updates the opened account document instead of making a new one.
    expect(await phone.docs.save('phone-copy', doc('edited'))).toEqual({ ok: true, revision: 2 });
    const listed = await phone.docs.list();
    expect(listed.ok && listed.docs.map((entry) => entry.id)).toEqual(['local-1']);
  });
});
