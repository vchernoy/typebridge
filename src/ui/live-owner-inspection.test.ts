import { beforeEach, expect, it, vi } from 'vitest';
import { readOwnedLiveRevision, type OwnerAccount, type ReviewedLiveRevision } from '../account/live-share-document';
import { createLiveOwnerCopies } from './live-owner-copies';
import { createLiveOwnerInspection } from './live-owner-inspection';
import { listedCopy, liveIdentity, testLifetime } from './live-owner-test-fixtures';

vi.mock('../account/live-share-document', () => ({ readOwnedLiveRevision: vi.fn() }));

const A = liveIdentity('a');
const head = { ...A, originalId: 'original', role: 'edit', grantPresent: true };
const reviewed: ReviewedLiveRevision = { identity: A, originalId: 'original', keyId: 'key', grantPresent: true, content: { title: 'T', text: 'text', format: 'plain' } };

beforeEach(() => { vi.mocked(readOwnedLiveRevision).mockReset().mockResolvedValue(reviewed); });

function setup(answer: () => unknown = () => head, identity: typeof A | undefined = A) {
  const life = testLifetime();
  const copies = createLiveOwnerCopies({ page: { copies: [listedCopy('a')], next: null }, identity, onChoices: () => undefined });
  const liveOwnerHead = vi.fn(async () => answer());
  const account = { client: { liveOwnerHead } } as unknown as OwnerAccount;
  return { life, copies, liveOwnerHead, ...createLiveOwnerInspection({ account, originalId: 'original', keyId: 'key', lifetime: life, copies }) };
}

it('reads who has access without the text, and keeps what it learns', async () => {
  const later = { ...A, revision: 5, commitId: 'd'.repeat(32) };
  const { grant, copies, liveOwnerHead, life } = setup(() => ({ ...head, ...later, role: 'view' }));
  expect(await grant()).toEqual({ reviewed: { identity: later, originalId: 'original', keyId: 'key', grantPresent: true }, role: 'view' });
  expect(liveOwnerHead).toHaveBeenCalledWith(A.id, life.signal, life.active);
  expect(copies.selected()).toMatchObject({ identity: later, role: 'view', archived: false });
  expect(readOwnedLiveRevision).not.toHaveBeenCalled();
});

it('reports a deleted original', async () => {
  const { grant, copies } = setup(() => ({ ...head, role: null, grantPresent: false, originalDeleted: true }));
  expect((await grant()).reviewed).toMatchObject({ grantPresent: false, originalDeleted: true });
  expect(copies.selected().archived).toBe(true);
});

it.each([
  ['no object', null],
  ['no identity', { ...head, generation: 'x' }],
  ['another original', { ...head, originalId: 'other' }],
  ['another copy', { ...head, id: 'b'.repeat(32) }],
  ['an older revision', { ...head, revision: 1 }],
  ['no word on the link', { ...head, grantPresent: undefined }],
  ['an unknown permission', { ...head, role: 'owner' }],
  ['a permission without a link', { ...head, grantPresent: false }],
  ['a deleted original with a link', { ...head, originalDeleted: true }],
  ['a deleted original that is not', { ...head, originalDeleted: false }],
])('keeps nothing of an answer with %s', async (_name, answer) => {
  const { grant, copies } = setup(() => answer);
  const before = copies.selected();
  await expect(grant()).rejects.toThrow('Invalid shared head');
  expect(copies.selected()).toEqual(before);
});

it('asks nothing without a selected copy or after the end, and keeps nothing of a late answer', async () => {
  const none = setup(undefined, undefined);
  none.copies.select('');
  await expect(none.grant()).rejects.toThrow('Missing shared identity');
  const over = setup();
  over.life.end();
  await expect(over.grant()).rejects.toThrow('ended');
  expect(none.liveOwnerHead).not.toHaveBeenCalled();
  expect(over.liveOwnerHead).not.toHaveBeenCalled();

  const late = setup(() => { late.life.end(); return { ...head, role: 'view' }; });
  await expect(late.revision()).rejects.toThrow('ended');
  expect(late.copies.selected().role).toBe('edit');
  expect(readOwnedLiveRevision).not.toHaveBeenCalled();
});

it('reads the exact revision of the head it has just seen', async () => {
  const { revision } = setup();
  expect(await revision()).toEqual({ reviewed, role: 'edit' });
  expect(readOwnedLiveRevision).toHaveBeenCalledWith(expect.anything(), A);
});

it.each([
  ['another original', { originalId: 'other' }],
  ['another state of the link', { grantPresent: false }],
  ['a deleted original', { originalDeleted: true as const }],
  ['another revision', { identity: { ...A, revision: 3 } }],
])('refuses a text with %s', async (_name, change) => {
  vi.mocked(readOwnedLiveRevision).mockResolvedValue({ ...reviewed, ...change });
  await expect(setup().revision()).rejects.toThrow('Changed shared head');
});

it('refuses a text that arrives after the end', async () => {
  const late = setup();
  vi.mocked(readOwnedLiveRevision).mockImplementation(async () => { late.life.end(); return reviewed; });
  await expect(late.revision()).rejects.toThrow('ended');
});
