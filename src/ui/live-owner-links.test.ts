import { beforeEach, expect, it, vi } from 'vitest';
import { readConfirmedOriginal, readOwnedLiveRevision, type OwnerAccount } from '../account/live-share-document';
import { continueOwnedLiveShare, createOwnedLiveShare, reissueOwnedLiveShare, revokeOwnedLiveShare, type LiveOwnerResult } from '../account/live-share-owner';
import { LIVE_REVISION_MAX, type LiveIdentity } from '../account/live-share-protocol';
import type { LiveMode } from '../view/live-document-session';
import { createLiveOwnerCopies } from './live-owner-copies';
import { createLiveOwnerLinks, type LiveOwnerLinks } from './live-owner-links';
import { LIVE_LINK_MS } from './live-owner-link-result';
import { listedCopy, liveIdentity, testLifetime } from './live-owner-test-fixtures';

vi.mock('../account/live-share-document', () => ({ readConfirmedOriginal: vi.fn(), readOwnedLiveRevision: vi.fn() }));
vi.mock('../account/live-share-owner', () => ({ createOwnedLiveShare: vi.fn(), revokeOwnedLiveShare: vi.fn(), reissueOwnedLiveShare: vi.fn(), continueOwnedLiveShare: vi.fn() }));

const SITE = 'https://site.test', HREF = '/editor.html?live=1#live=1.secret', EXPIRES = 1000 + LIVE_LINK_MS;
const A = liveIdentity('a'), closed = { ...A, revision: 3 }, capped = { ...A, revision: LIVE_REVISION_MAX };
const content = { title: 'T', text: 'text', format: 'plain' } as const;
const original = { id: 'original', revision: 4, fingerprint: 'f', keyId: 'key', content };
const made = { kind: 'shared', identity: { ...A, revision: 4, epoch: 2 }, href: HREF } as const;
let events: string[], during: (event: string) => void;

/** A request is on its way: `during` can change something before its answer. */
const sent = (event: string) => { events.push(event); during(event); };
const answer = <T>(event: string, value: T) => async () => { sent(event); return value; };
beforeEach(() => {
  events = [];
  during = () => undefined;
  vi.mocked(readConfirmedOriginal).mockReset().mockImplementation(answer('read original', original));
  vi.mocked(readOwnedLiveRevision).mockReset().mockImplementation(async (_account, identity) => {
    sent(`read ${identity.revision}`);
    return { identity, originalId: 'original', keyId: 'key', grantPresent: false, content };
  });
  vi.mocked(createOwnedLiveShare).mockReset().mockImplementation(answer('create', made));
  vi.mocked(revokeOwnedLiveShare).mockReset().mockImplementation(answer('revoke', { kind: 'revoked', identity: closed }));
  vi.mocked(reissueOwnedLiveShare).mockReset().mockImplementation(answer('reissue', made));
  vi.mocked(continueOwnedLiveShare).mockReset().mockImplementation(answer('continue', made));
});

/** What the inspection finds now. */
type Found = { identity?: LiveIdentity; role?: LiveMode | null; grantPresent?: boolean; originalDeleted?: true };

function setup(found: Found = {}, options: { permission?: LiveMode; href?: string; agree?: () => boolean; selected?: boolean } = {}) {
  const life = testLifetime(), { identity = A, role = 'edit', grantPresent = role !== null, originalDeleted } = found;
  const copies = createLiveOwnerCopies({ page: { copies: [listedCopy('a')], next: null }, identity: options.selected === false ? undefined : A, onChoices: () => undefined });
  if (options.selected !== false) copies.share({ identity: A, href: options.href ?? HREF, role: 'edit' }, listedCopy('a'));
  const reviewed = { identity, originalId: 'original', keyId: 'key', grantPresent, ...(originalDeleted ? { originalDeleted } : {}), content };
  const state = () => `${copies.link() ? 'link' : 'no link'}, role ${copies.selected().role}`;
  const reported: [LiveOwnerResult, LiveMode, string | undefined][] = [];
  const links = createLiveOwnerLinks({
    account: {} as OwnerAccount, originalId: 'original', origin: SITE, now: () => 1000, lifetime: life, copies,
    inspection: { grant: answer('inspect', { reviewed, role }), revision: answer('inspect text', { reviewed, role }) },
    permission: () => options.permission ?? 'view',
    ask: async (_opener, title) => { events.push(`ask ${title}`); return options.agree?.() ?? true; },
    report: (result, permission, from) => { events.push(`report ${result.kind}`); reported.push([result, permission, from]); },
    tell: text => { events.push(`“${text.split(/[.;]/)[0]}”`); },
    clipboard: async value => { sent(`clipboard ${value}`); },
  });
  return { life, copies, state, reported, links, opener: {} as HTMLButtonElement };
}

it('creates a link after the owner has seen the saved original', async () => {
  const { links, opener, reported, life } = setup({}, { selected: false, permission: 'edit' });
  await links.create(opener);
  expect(events).toEqual(['read original', 'ask Create Live Share link?', 'create', 'report shared']);
  expect(createOwnedLiveShare).toHaveBeenCalledWith({}, original, '/editor.html', 'edit', EXPIRES, life.signal, life.active);
  expect(reported).toEqual([[made, 'edit', undefined]]);
});

it('creates nothing beside a selected copy, or after the end', async () => {
  const selected = setup();
  await selected.links.create(selected.opener);
  expect(events).toEqual([]);
  const over = setup({}, { selected: false });
  over.life.end();
  await expect(over.links.create(over.opener)).rejects.toThrow('ended');
  expect(events).toEqual(['read original']);
});

it.each(['create', 'revoke', 'reissue', 'continueCopy'] as const)('%s changes nothing when the owner refuses', async action => {
  const { links, opener, state } = setup(action === 'continueCopy' ? { identity: capped, role: null } : {}, { agree: () => false, selected: action !== 'create' });
  const before = state();
  await links[action](opener);
  expect(events.at(-1)).toMatch(/^ask /);
  expect(state()).toBe(before);
});

it('copies the link only after finding it still active', async () => {
  const { links, opener, state } = setup();
  await links.copy(opener);
  expect(events).toEqual(['inspect text', `clipboard ${SITE}${HREF}`, '“Link copied”']);
  expect(state()).toBe('link, role edit');
});

it.each([
  ['with another permission now', { role: 'view' }, '“This link is no longer active”', 'link'],
  ['of an earlier epoch', { identity: { ...A, epoch: 2 } }, '“This link is no longer active”', 'link'],
  ['of a copy at its revision limit', { identity: capped }, '“Revision limit reached”', 'no link'],
] as const)('does not copy a link %s', async (_name, found, said, kept) => {
  const { links, opener, state } = setup(found);
  await links.copy(opener);
  expect(events).toEqual(['inspect text', said]);
  expect(state()).toBe(`${kept}, role edit`);
});

it.each(['https://other.test/editor.html?live=1#live=1.secret', '/read.html?live=1#live=1.secret', '/editor.html#live=1.secret', '/editor.html?live=1#doc=secret'])(
  'never copies a link of another kind or site, and does not say it: %s', async href => {
    const { links, opener, state } = setup({}, { href });
    await links.copy(opener);
    expect(events).toEqual(['inspect text', '“Link could not be verified”']);
    expect(state()).toBe('no link, role edit');
  });

it('copies nothing without a link, or when the controls end during the check', async () => {
  const none = setup();
  none.copies.dropLink();
  await none.links.copy(none.opener);
  expect(events).toEqual([]);
  const late = setup();
  const copying = late.links.copy(late.opener);
  late.life.end();
  await expect(copying).rejects.toThrow('ended');
  expect(events).toEqual(['inspect text']);
});

it('revokes by the reviewed epoch, and forgets the link before the request', async () => {
  const { links, opener, state, copies, life } = setup();
  vi.mocked(revokeOwnedLiveShare).mockImplementation(async () => { events.push(`revoke with ${state()}`); return { kind: 'revoked', identity: closed }; });
  await links.revoke(opener);
  expect(events).toEqual(['inspect', 'ask Revoke all access?', 'revoke with no link, role null', '“Link revoked for everyone”']);
  expect(vi.mocked(revokeOwnedLiveShare).mock.calls[0]!.slice(1)).toEqual([expect.objectContaining({ identity: A }), life.signal, life.active]);
  expect(copies.selected()).toMatchObject({ identity: closed, role: null });
});

it('reports a revoke that failed, and says so when there is no link', async () => {
  vi.mocked(revokeOwnedLiveShare).mockResolvedValue({ kind: 'unavailable' });
  const failed = setup();
  await failed.links.revoke(failed.opener);
  expect(events).toEqual(['inspect', 'ask Revoke all access?', 'report unavailable']);
  expect(failed.state()).toBe('no link, role null');
  events = [];
  const none = setup({ role: null });
  await none.links.revoke(none.opener);
  expect(events).toEqual(['inspect', '“There is no link to revoke”']);
});

it('reissues in two steps: ends the active link, then makes a new one from the closed revision', async () => {
  const { links, opener, state, reported } = setup({}, { permission: 'edit' });
  vi.mocked(revokeOwnedLiveShare).mockImplementation(async () => { events.push(`revoke with ${state()}`); return { kind: 'revoked', identity: closed }; });
  await links.reissue(opener);
  expect(events).toEqual(['inspect', 'ask Replace Live Share link?', 'revoke with no link, role null', 'read 3', 'reissue', 'report shared']);
  expect(vi.mocked(reissueOwnedLiveShare).mock.calls[0]!.slice(1, 5)).toEqual([expect.objectContaining({ identity: closed }), '/editor.html', 'edit', EXPIRES]);
  expect(reported).toEqual([[made, 'edit', undefined]]);
});

it('reissues an expired link without a revoke, and then reports a failure as it is', async () => {
  vi.mocked(reissueOwnedLiveShare).mockImplementation(answer('reissue', { kind: 'conflict' }));
  const { links, opener } = setup({ role: null, grantPresent: true });
  await links.reissue(opener);
  expect(events).toEqual(['inspect', 'ask Replace Live Share link?', 'read 2', 'reissue', 'report conflict']);
});

it.each([
  ['the revoke is not confirmed', () => vi.mocked(revokeOwnedLiveShare).mockResolvedValue({ kind: 'unavailable' }), '“Could not confirm revocation”'],
  ['the closed revision cannot be read', () => vi.mocked(readOwnedLiveRevision).mockRejectedValue(new Error('secret')), '“Old link revoked”'],
  ['someone made another link meanwhile', () => vi.mocked(readOwnedLiveRevision).mockResolvedValue({ identity: closed, originalId: 'original', keyId: 'key', grantPresent: true, content }), '“Old link revoked”'],
  ['the closed copy has another original', () => vi.mocked(readOwnedLiveRevision).mockResolvedValue({ identity: closed, originalId: 'other', keyId: 'key', grantPresent: false, content }), '“Old link revoked”'],
])('issues no new link when %s', async (_name, arrange, said) => {
  arrange();
  const { links, opener, state } = setup();
  await links.reissue(opener);
  expect(reissueOwnedLiveShare).not.toHaveBeenCalled();
  expect(events.at(-1)).toBe(said);
  expect(state()).toBe('no link, role null');
});

it('says that the old link is gone when the new one is not confirmed', async () => {
  vi.mocked(reissueOwnedLiveShare).mockResolvedValue({ kind: 'owner-limit' });
  const { links, opener, reported } = setup();
  await links.reissue(opener);
  expect(events.at(-1)).toBe('“Old link revoked”');
  expect(reported).toEqual([]);
});

it('refuses to reissue for a deleted original, at the revision limit, or for another original', async () => {
  for (const found of [{ originalDeleted: true, role: null }, { identity: capped }] satisfies Found[]) {
    const { links, opener } = setup(found);
    await links.reissue(opener);
  }
  expect(events).toEqual(['inspect', '“The original was deleted”', 'inspect', '“Revision limit reached”']);
  vi.mocked(readOwnedLiveRevision).mockResolvedValue({ identity: A, originalId: 'other', keyId: 'key', grantPresent: false, content });
  const other = setup({ role: null });
  await expect(other.links.reissue(other.opener)).rejects.toThrow('Changed original binding');
  expect(reissueOwnedLiveShare).not.toHaveBeenCalled();
});

it('makes no second request when the controls end between the two steps of a reissue', async () => {
  const late = setup();
  vi.mocked(revokeOwnedLiveShare).mockImplementation(async () => { late.life.end(); return { kind: 'revoked', identity: closed }; });
  await expect(late.links.reissue(late.opener)).rejects.toThrow('ended');
  expect(readOwnedLiveRevision).not.toHaveBeenCalled();
  expect(reissueOwnedLiveShare).not.toHaveBeenCalled();
});

// What create and continue answer is checked in live-owner-link-result.ts, which has its own test.
it.each([
  ['create', 'read original'],
  ['copy', 'inspect text'],
  ['copy', `clipboard ${SITE}${HREF}`],
  ['revoke', 'revoke'],
  ['reissue', 'revoke'],
  // This one is told, but the controls show nothing after the end: see live-owner-controls.test.ts.
  ['reissue', 'read 3', {}, ['“Old link revoked”']],
  ['reissue', 'read 2', { role: null }],
  ['reissue', 'reissue'],
] satisfies [keyof LiveOwnerLinks, string, Found?, string[]?][])('%s goes no further when the controls end during “%s”', async (action, request, found = {}, told = []) => {
  const { life, links, opener, copies } = setup(found, { selected: action !== 'create' });
  const state = () => ({ ...copies.selected(), link: copies.link() });
  let atEnd: unknown;
  during = event => { if (event === request) { life.end(); atEnd = state(); } };
  await links[action](opener).catch((error: Error) => expect(error.message).toBe('ended'));
  expect(events.slice(events.indexOf(request))).toEqual([request, ...told]);
  expect(state()).toEqual(atEnd);
});

it('continues a closed copy at its revision limit as a new one', async () => {
  const { links, opener, copies, reported } = setup({ identity: capped, role: null }, { permission: 'edit' });
  await links.continueCopy(opener);
  expect(events).toEqual(['inspect text', 'ask Continue from closed revision limit?', 'continue', 'report shared']);
  expect(copies.link()).toBeUndefined();
  expect(reported).toEqual([[made, 'edit', A.id]]);
});

it.each([
  ['before the revision limit', { role: null }, '“The copy has not reached its revision limit”'],
  ['after the original was deleted', { identity: capped, role: null, originalDeleted: true }, '“The original was deleted”'],
  ['while its link is there', { identity: capped }, '“Explicitly revoke the old link before continuing”'],
] satisfies [string, Found, string][])('does not continue %s', async (_name, found, said) => {
  const { links, opener } = setup(found);
  await links.continueCopy(opener);
  expect(events).toEqual(['inspect text', said]);
});

it('does not continue a copy twice', async () => {
  const { links, opener, copies } = setup({ identity: capped, role: null });
  copies.showPage({ copies: [listedCopy('a', { continuedTo: 'b'.repeat(32) })], next: null });
  await links.continueCopy(opener);
  expect(events).toEqual(['inspect text', '“Already continued as a new working copy”']);
});
