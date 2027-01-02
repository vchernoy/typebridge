import { beforeEach, expect, it, vi } from 'vitest';
import { listOwnedLiveHistory, readOwnedLiveHistoryVersion, readOwnedLiveRevision, type LiveHistoryInfo, type OwnerAccount, type ReviewedLiveRevision } from '../account/live-share-document';
import { LIVE_REVISION_MAX } from '../account/live-share-protocol';
import type { StoredVersion } from '../editor/versions';
import { createLiveOwnerRecovery, type LiveOwnerRecoveryDeps } from './live-owner-recovery';
import { liveIdentity, testLifetime } from './live-owner-test-fixtures';

vi.mock('../account/live-share-document', () => ({ listOwnedLiveHistory: vi.fn(), readOwnedLiveHistoryVersion: vi.fn(), readOwnedLiveRevision: vi.fn() }));

const content = { title: 'T', text: 'latest', format: 'plain' } as const;
const reviewedAt = (revision: number): ReviewedLiveRevision => ({ identity: liveIdentity('a', { revision }), originalId: 'original', keyId: 'key', grantPresent: false, content });
const info = (revision: number, changes: Partial<LiveHistoryInfo> = {}): LiveHistoryInfo => (
  { ...liveIdentity('a', { revision }), savedAt: revision, keptAt: revision + 1, sealedBytes: 10, ...changes });
const version = (revision: number): StoredVersion => (
  { documentId: liveIdentity('a').id, revision, savedAt: revision, keptAt: revision + 1, size: 8, title: 'Then', text: `text ${revision}`, format: 'plain' });
const opener = {} as HTMLButtonElement;

beforeEach(() => {
  vi.mocked(readOwnedLiveRevision).mockReset().mockImplementation(async (_account, identity) => reviewedAt(identity.revision));
  vi.mocked(listOwnedLiveHistory).mockReset().mockResolvedValue([info(3), info(2), info(1, { generation: '9'.repeat(32) })]);
  vi.mocked(readOwnedLiveHistoryVersion).mockReset().mockImplementation(async (_account, { revision }) => version(revision));
});

function setup({ reviewed = reviewedAt(3), showHistory = async (_shown, versions, read) => read(versions[0]!.revision), agree = true, saved = true }: {
  reviewed?: ReviewedLiveRevision; showHistory?: LiveOwnerRecoveryDeps['showHistory']; agree?: boolean; saved?: boolean;
} = {}) {
  const life = testLifetime(), said: string[] = [], recover = vi.fn(async () => saved), shown = vi.fn(showHistory);
  const recovery = createLiveOwnerRecovery({
    account: {} as OwnerAccount, originalId: 'original', lifetime: life, inspection: { revision: async () => ({ reviewed, role: null }) },
    ask: async () => agree, showHistory: shown, recover, tell: text => { said.push(text); },
  });
  return { life, said, recover, shown, ...recovery };
}

it.each([
  ['at the revision limit', reviewedAt(LIVE_REVISION_MAX)],
  ['of a deleted original', { ...reviewedAt(3), originalDeleted: true as const }],
])('keeps the latest revision %s as a local copy', async (_name, reviewed) => {
  const { keepLatest, recover, said, life } = setup({ reviewed });
  await keepLatest(opener);
  expect(recover).toHaveBeenCalledWith(content, life.signal);
  expect(said).toEqual(['Latest accepted revision saved as a separate local copy.']);
});

it('keeps no copy before the limit, after a refusal, or of a text that the owner did not review', async () => {
  const early = setup();
  await early.keepLatest(opener);
  expect(early.said).toEqual(['The copy has not reached its revision limit.']);
  const refused = setup({ reviewed: reviewedAt(LIVE_REVISION_MAX), agree: false });
  await refused.keepLatest(opener);
  expect(readOwnedLiveRevision).not.toHaveBeenCalled();
  for (const change of [{ originalId: 'other' }, { content: { ...content, text: 'newer' } }, { content: { ...content, title: 'X' } }, { content: { ...content, format: 'markdown' as const } }]) {
    vi.mocked(readOwnedLiveRevision).mockResolvedValueOnce({ ...reviewedAt(LIVE_REVISION_MAX), ...change });
    const changed = setup({ reviewed: reviewedAt(LIVE_REVISION_MAX) });
    await expect(changed.keepLatest(opener)).rejects.toThrow('Changed reviewed source');
    expect(changed.recover).not.toHaveBeenCalled();
  }
});

it('says when a local copy is not confirmed', async () => {
  const latest = setup({ reviewed: reviewedAt(LIVE_REVISION_MAX), saved: false }), older = setup({ saved: false });
  await latest.keepLatest(opener);
  await older.history(opener);
  expect(latest.said).toEqual(['Could not confirm the local recovery copy. The old shared copy is unchanged.']);
  expect(older.said).toEqual(['Could not confirm the recovery copy. Shared copy and original are unchanged.']);
});

it('offers the earlier revisions of this copy, and keeps the chosen one as the server has it now', async () => {
  const { history, shown, recover, said, life } = setup();
  await history(opener);
  expect(shown).toHaveBeenCalledWith({ id: liveIdentity('a').id, ...content, private: false },
    [{ documentId: liveIdentity('a').id, revision: 2, savedAt: 2, keptAt: 3, size: 10 }], expect.any(Function), opener, life.signal);
  expect(readOwnedLiveHistoryVersion).toHaveBeenCalledTimes(2); // shown, and read again before it is kept
  expect(recover).toHaveBeenCalledWith({ title: expect.any(String), text: 'text 2', format: 'plain' }, life.signal);
  expect(said).toEqual(['Version saved as a separate recovery document.']);
});

it.each([
  ['text', { text: 'x' }], ['title', { title: 'x' }], ['format', { format: 'markdown' as const }], ['time', { savedAt: 9 }],
])('keeps no version whose %s differs from what was shown', async (_name, change) => {
  const { history, recover, said } = setup({ showHistory: async (_shown, _versions, read) => ({ ...(await read(2))!, ...change }) });
  await history(opener);
  expect(recover).not.toHaveBeenCalled();
  expect(said).toEqual(['Selected history changed while it was being reviewed. No recovery copy was created.']);
});

it('reads only listed versions, and refuses a chosen one that is not', async () => {
  const unlisted = setup({ showHistory: async (_shown, _versions, read) => read(7) });
  await unlisted.history(opener);
  expect(readOwnedLiveHistoryVersion).not.toHaveBeenCalled();
  expect(unlisted.said).toEqual([]);
  for (const change of [{ revision: 7 }, { documentId: 'other' }]) {
    const { history, recover } = setup({ showHistory: async () => ({ ...version(2), ...change }) });
    await expect(history(opener)).rejects.toThrow('History selection changed');
    expect(recover).not.toHaveBeenCalled();
  }
});

it('keeps nothing once the controls have ended', async () => {
  const late = setup({ showHistory: async (_shown, _versions, read) => {
    const chosen = await read(2);
    late.life.end();
    expect(await read(2)).toBeUndefined();
    return chosen;
  } });
  await late.history(opener);
  expect(late.recover).not.toHaveBeenCalled();
  expect(late.said).toEqual([]);
});
