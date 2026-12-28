import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { accountTestServer, TEST_LIVE_INCARNATION, TEST_API, testToken } from '../../server/src/test-account-server';
import { sha256Hex } from '../../server/src/api';
import { LiveShareStore } from '../../server/src/live-share-store';
import { AccountClient } from './client';
import { generateKey, sealLiveDocument, wrapLiveKey, WrongKeyError } from './keys';
import { listOwnedLiveHistory, readOwnedLiveHistoryVersion, readConfirmedOriginal, readOwnedLiveRevision, saveReviewedLiveRevisionBack, type LiveIdentity } from './live-share-document';
import { deleteStoredDocument, openStoredDocument, saveDocument, setUpAccount } from './session';
import type { AccountDocumentContent } from './documents';
import { diffText } from '../editor/text-diff';
import { recoveryVersionContent } from '../editor/version-policy';

const ID = () => randomBytes(16).toString('hex');
const NOW = 1_700_000_000_000;
const original = { title: 'Original', text: 'Private text', format: 'plain' } as const;
const shared = { title: 'Edited', text: 'Работа 👋', format: 'markdown' } as const;
const accountPayload = ({ title, text, format }: AccountDocumentContent) => ({ title, content: { text, format } });

async function fixture() {
  const server = accountTestServer({ now: NOW });
  server.deps.liveShare = new LiveShareStore(server.d1, server.r2, ID, TEST_LIVE_INCARNATION);
  const token = await testToken('user_a', NOW);
  const client = new AccountClient(TEST_API, async () => token, server.fetch);
  const unlocked = await setUpAccount(client);
  const owner = { client, use: () => unlocked, unlocked };
  const targetId = ID();
  await saveDocument(client, unlocked, targetId, 0, accountPayload(original));
  const originalSnapshot = await readConfirmedOriginal(owner, targetId);
  const liveKey = await generateKey();
  let h: LiveIdentity = { id: ID(), generation: ID(), revision: 1, commitId: ID(), epoch: 1 };
  const grant = randomBytes(32).toString('base64url');
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const create = await server.fetch(TEST_API + '/live/' + h.id, { method: 'POST', headers, body: JSON.stringify({
    generation: h.generation, original: { id: targetId, revision: 1, fingerprint: originalSnapshot.fingerprint }, nextCommitId: h.commitId, content: await sealLiveDocument(liveKey, h, shared),
    tokenHash: await sha256Hex(grant), role: 'edit', expiresAt: NOW + 60_000, keyId: unlocked.keyId,
    wrappedKey: await wrapLiveKey(unlocked.masterKey, liveKey, h.id, h.generation, h.epoch, targetId),
  }) });
  expect(create.status).toBe(201);
  const identity = h;
  const inspect = () => readOwnedLiveRevision(owner, identity);
  const edit = async () => {
    const next = { ...h, commitId: ID(), revision: h.revision + 1 };
    const result = await server.fetch(TEST_API + '/live/' + h.id, {
      method: 'PUT', headers: { ...headers, Authorization: 'Live ' + grant },
      body: JSON.stringify({ ...h, nextCommitId: next.commitId, content: await sealLiveDocument(liveKey, next, { ...shared, text: 'Later' }) }),
    });
    expect(result.status).toBe(200);
    h = next;
  };
  const revoke = async () => {
    const result = await server.fetch(TEST_API + '/live/' + h.id + '/revoke', { method: 'POST', headers, body: JSON.stringify({ generation: h.generation, epoch: h.epoch, originalId: targetId }) });
    expect(result.status).toBe(200);
  };
  const reissue = async () => {
    const key = await generateKey(), next = { ...h, revision: h.revision + 1, epoch: h.epoch + 1, commitId: ID() };
    const result = await server.fetch(TEST_API + '/live/' + h.id + '/reissue', { method: 'POST', headers, body: JSON.stringify({ ...h,
      nextCommitId: next.commitId, content: await sealLiveDocument(key, next, shared),
      tokenHash: await sha256Hex(randomBytes(32).toString('base64url')), role: 'edit', expiresAt: NOW + 60_000, keyId: unlocked.keyId,
      wrappedKey: await wrapLiveKey(unlocked.masterKey, key, h.id, h.generation, next.epoch, targetId),
    }) });
    expect(result.status).toBe(200);
    h = next;
    return h;
  };
  const stored = () => openStoredDocument(client, unlocked, targetId);
  return { server, token, client, unlocked, owner, identity, targetId, originalSnapshot, edit, revoke, reissue, inspect, stored, grant };
}

describe('owner-only live revision Save Back foundation (real API, D1, R2)', () => {
  it('reads a normal account document payload and uses existing private document encryption/CAS', async () => {
    const f = await fixture();
    const reviewed = await f.inspect();
    expect(reviewed.content).toEqual(shared);
    expect(await f.stored()).toEqual({ revision: 1, ...accountPayload(original) });
    expect(await saveReviewedLiveRevisionBack(f.owner, reviewed, f.originalSnapshot)).toBe(2);
    expect(await f.stored()).toEqual({ revision: 2, ...accountPayload(shared) });
    expect((await f.inspect()).content).toEqual(shared);
  });

  it('refuses newer or incorrect live source without writing the original', async () => {
    const f = await fixture(), reviewed = await f.inspect();
    await expect(readOwnedLiveRevision(f.owner, { ...f.identity, commitId: ID() })).rejects.toMatchObject({ status: 409 });
    await expect(saveReviewedLiveRevisionBack(f.owner, { ...reviewed, content: { ...shared, text: 'tampered preview' } }, f.originalSnapshot)).rejects.toMatchObject({ reason: 'source_changed' });
    await f.edit();
    await expect(saveReviewedLiveRevisionBack(f.owner, reviewed, f.originalSnapshot)).rejects.toMatchObject({ status: 409 });
    expect(await f.stored()).toEqual({ revision: 1, ...accountPayload(original) });
  });

  it('refuses stale, missing, deleted or incorrect destinations and account key mismatches', async () => {
    const f = await fixture(), reviewed = await f.inspect();
    await expect(saveReviewedLiveRevisionBack(f.owner, reviewed, { ...f.originalSnapshot, content: { ...original, text: 'wrong snapshot' } })).rejects.toMatchObject({ reason: 'original_changed' });
    await expect(saveReviewedLiveRevisionBack(f.owner, reviewed, { ...f.originalSnapshot, id: ID() })).rejects.toMatchObject({ reason: 'original_changed' });
    await expect(saveReviewedLiveRevisionBack(f.owner, reviewed, { ...f.originalSnapshot, keyId: ID() })).rejects.toMatchObject({ reason: 'wrong_account' });
    await saveDocument(f.client, f.unlocked, f.targetId, 1, { title: 'New private version', content: { text: 'private edit', format: 'plain' } });
    await expect(saveReviewedLiveRevisionBack(f.owner, reviewed, f.originalSnapshot)).rejects.toMatchObject({ reason: 'original_changed' });
    await deleteStoredDocument(f.client, f.unlocked, f.targetId, 2);
    await expect(saveReviewedLiveRevisionBack(f.owner, reviewed, f.originalSnapshot)).rejects.toMatchObject({ reason: 'original_changed' });
    expect(await f.stored()).toBeNull();
  });

  it('does not overwrite a private revision changed between inspection and PUT', async () => {
    const f = await fixture(), reviewed = await f.inspect();
    const raced = new AccountClient(TEST_API, async () => f.token, async (input, init) => {
      if (init?.method === 'PUT') await saveDocument(f.client, f.unlocked, f.targetId, 1, { title: 'Concurrent edit', content: { text: 'other writer', format: 'plain' } });
      return f.server.fetch(input, init);
    });
    await expect(saveReviewedLiveRevisionBack({ ...f.owner, client: raced }, reviewed, f.originalSnapshot)).rejects.toMatchObject({ status: 409 });
    expect(await f.stored()).toEqual({ revision: 2, title: 'Concurrent edit', content: { text: 'other writer', format: 'plain' } });
  });

  it('rejects wrong owner credentials and mismatched cryptographic key', async () => {
    const f = await fixture();
    const otherToken = await testToken('user_b', NOW);
    const client = new AccountClient(TEST_API, async () => otherToken, f.server.fetch);
    await expect(readOwnedLiveRevision({ ...f.owner, client }, f.identity)).rejects.toMatchObject({ status: 404 });
    const wrong = { masterKey: await generateKey(), keyId: f.unlocked.keyId };
    await expect(readOwnedLiveRevision({ ...f.owner, use: () => wrong, unlocked: wrong }, f.identity)).rejects.toBeInstanceOf(WrongKeyError);
    expect(await f.stored()).toEqual({ revision: 1, ...accountPayload(original) });
  });
});

describe('durable original binding, source and restore ABA fences', () => {
  it('refuses a different same-owner document of identical content, also at the server CAS', async () => {
    const f = await fixture(), reviewed = await f.inspect(), otherId = ID();
    await saveDocument(f.client, f.unlocked, otherId, 0, accountPayload(original));
    const wrong = await readConfirmedOriginal(f.owner, otherId);
    await expect(saveReviewedLiveRevisionBack(f.owner, reviewed, wrong)).rejects.toMatchObject({ reason: 'original_changed' });
    await expect(saveDocument(f.client, f.unlocked, wrong.id, wrong.revision, accountPayload(shared), true, {
      ...reviewed.identity, grantPresent: reviewed.grantPresent, fingerprint: wrong.fingerprint,
    })).rejects.toMatchObject({ status: 409 });
    expect(await openStoredDocument(f.client, f.unlocked, wrong.id)).toEqual({ revision: 1, ...accountPayload(original) });
    expect(await f.stored()).toEqual({ revision: 1, ...accountPayload(original) });
  });

  it.each(['edit', 'revoke', 'reissue', 'rotate-incarnation'] as const)('fences source %s while the private upload is already in progress', async (event) => {
    const f = await fixture(), reviewed = await f.inspect();
    const put = f.server.r2.put.bind(f.server.r2);
    let once = true;
    f.server.r2.put = async (key, bytes) => {
      if (once && key.startsWith('a/')) {
        once = false;
        if (event === 'edit') await f.edit();
        else if (event === 'rotate-incarnation') f.server.d1.db.prepare('UPDATE live_share_incarnation SET incarnation=?').run('b'.repeat(32));
        else {
          await f.revoke();
          if (event === 'reissue') {
            const next = await f.reissue();
            expect((await readOwnedLiveRevision(f.owner, next)).originalId).toBe(f.targetId);
          }
        }
      }
      await put(key, bytes);
    };
    await expect(saveReviewedLiveRevisionBack(f.owner, reviewed, f.originalSnapshot)).rejects.toMatchObject({ status: 409 });
    expect(await f.stored()).toEqual({ revision: 1, ...accountPayload(original) });
  });

  it('allows an explicitly rereviewed revoked copy without reviving the share grant', async () => {
    const f = await fixture();
    await f.revoke();
    const reviewed = await f.inspect();
    expect(reviewed.grantPresent).toBe(false);
    expect(await saveReviewedLiveRevisionBack(f.owner, reviewed, f.originalSnapshot)).toBe(2);
    const guest = await f.server.fetch(TEST_API + '/live/' + f.identity.id, { headers: { Authorization: 'Live ' + f.grant } });
    expect(guest.status).toBe(404);
  });

  it('fences delete after the private upload begins without recreating the original', async () => {
    const f = await fixture(), reviewed = await f.inspect();
    const put = f.server.r2.put.bind(f.server.r2);
    let once = true;
    f.server.r2.put = async (key, bytes) => {
      if (once && key.startsWith('a/')) {
        once = false;
        await deleteStoredDocument(f.client, f.unlocked, f.targetId, 1);
      }
      await put(key, bytes);
    };
    await expect(saveReviewedLiveRevisionBack(f.owner, reviewed, f.originalSnapshot)).rejects.toMatchObject({ status: 409 });
    expect(await f.stored()).toBeNull();
  });

  it('fences a backup restore followed by a different private write to the same revision during upload', async () => {
    const f = await fixture(), reviewed = await f.inspect(), restore = f.server.backUp();
    await saveDocument(f.client, f.unlocked, f.targetId, 1, accountPayload(original));
    const target = await readConfirmedOriginal(f.owner, f.targetId);
    const put = f.server.r2.put.bind(f.server.r2);
    let once = true;
    f.server.r2.put = async (key, bytes) => {
      if (once && key.startsWith('a/')) {
        once = false;
        restore();
        await saveDocument(f.client, f.unlocked, f.targetId, 1, accountPayload(original));
        const divergent = await readConfirmedOriginal(f.owner, f.targetId);
        expect(divergent.revision).toBe(target.revision);
        expect(divergent.content).toEqual(target.content);
        expect(divergent.fingerprint).not.toBe(target.fingerprint);
      }
      await put(key, bytes);
    };
    await expect(saveReviewedLiveRevisionBack(f.owner, reviewed, target)).rejects.toMatchObject({ status: 409 });
    expect(await f.stored()).toEqual({ revision: 2, ...accountPayload(original) });
  });

  it('cryptographically authenticates the original metadata in the owner wrapper', async () => {
    const f = await fixture();
    const tampered = new AccountClient(TEST_API, async () => f.token, async (input, init) => {
      const response = await f.server.fetch(input, init);
      const body = await response.json();
      body.head.originalId = ID();
      return new Response(JSON.stringify(body), { status: response.status });
    });
    await expect(readOwnedLiveRevision({ ...f.owner, client: tampered }, f.identity)).rejects.toBeInstanceOf(WrongKeyError);
  });
});

describe('owner-only historical snapshots with ordinary recovery semantics', () => {
  it('authenticates old epoch ciphertext, reuses ordinary diff and opens it as a separate document', async () => {
    const f = await fixture();
    expect(await listOwnedLiveHistory(f.owner, f.identity.id)).toEqual([]);
    await f.edit();
    await f.revoke();
    const h3 = await f.reissue();
    await f.revoke();
    const h4 = await f.reissue();
    const versions = await listOwnedLiveHistory(f.owner, f.identity.id);
    expect(versions.map(v => [v.revision, v.epoch])).toEqual([[h3.revision, h3.epoch], [2, 1], [1, 1]]);
    expect(versions.every(v => Object.keys(v).includes('sealedBytes') && !Object.keys(v).includes('wrappedKey'))).toBe(true);
    const initial = await readOwnedLiveHistoryVersion(f.owner, versions[2]!);
    expect(initial).toMatchObject({ revision: 1, text: shared.text, title: shared.title, format: shared.format, size: shared.text.length * 2 });
    const prior = await readOwnedLiveHistoryVersion(f.owner, versions[1]!);
    expect(prior.text).toBe('Later');
    expect(diffText(prior.text, initial.text)).toEqual([{ kind: 'old', text: 'Later' }, { kind: 'new', text: shared.text }]);
    const modern = await readOwnedLiveHistoryVersion(f.owner, versions[0]!);
    expect(modern.text).toBe(shared.text);
    const recovery = recoveryVersionContent(initial), recoveryId = ID();
    await saveDocument(f.client, f.unlocked, recoveryId, 0, accountPayload(recovery));
    expect(await openStoredDocument(f.client, f.unlocked, recoveryId)).toEqual({ revision: 1, ...accountPayload(recovery) });
    expect(await f.stored()).toEqual({ revision: 1, ...accountPayload(original) });
    expect((await readOwnedLiveRevision(f.owner, h4)).content).toEqual(shared);
    await expect(readOwnedLiveHistoryVersion(f.owner, { ...versions[2]!, commitId: ID() })).rejects.toMatchObject({ status: 404 });
    await expect(readOwnedLiveHistoryVersion(f.owner, { ...versions[2]!, savedAt: versions[2]!.savedAt + 1 })).rejects.toMatchObject({ reason: 'source_changed' });
    // Old-epoch bearer capability remains revoked; keys do not accompany list metadata.
    const denied = await f.server.fetch(TEST_API + '/live/' + f.identity.id + '/history', { headers: { Authorization: 'Live ' + f.grant } });
    expect(denied.status).toBe(404);
    const otherToken = await testToken('user_b', NOW);
    const other = new AccountClient(TEST_API, async () => otherToken, f.server.fetch);
    await expect(listOwnedLiveHistory({ ...f.owner, client: other }, f.identity.id)).rejects.toMatchObject({ status: 404 });
  });
});
