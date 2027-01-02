import { beforeEach, expect, it, vi } from 'vitest';
import { listOwnedLiveCopies, type OwnedLiveCopyPage } from '../account/live-share-discovery';
import type { OwnerAccount } from '../account/live-share-document';
import { LIVE_REVISION_MAX } from '../account/live-share-protocol';
import type { LiveMode } from '../view/live-document-session';
import { createLiveOwnerCopies } from './live-owner-copies';
import { createLiveOwnerCopyChoice } from './live-owner-copy-choice';
import { listedCopy, liveIdentity, testLifetime } from './live-owner-test-fixtures';

vi.mock('../account/live-share-discovery', () => ({ listOwnedLiveCopies: vi.fn() }));

const A = liveIdentity('a'), B = liveIdentity('b');
const page: OwnedLiveCopyPage = { copies: [listedCopy('a'), listedCopy('b', { role: 'view' })], next: B.id };
const opener = {} as HTMLButtonElement;

beforeEach(() => { vi.mocked(listOwnedLiveCopies).mockReset(); });

function setup({ found = {}, listed = page }: { found?: { revision?: number; role?: LiveMode | null; originalDeleted?: true }; listed?: OwnedLiveCopyPage | undefined } = {}) {
  const life = testLifetime(), events: string[] = [], state = { busy: false };
  const { revision = 2, role = 'edit', originalDeleted } = found;
  const copies = createLiveOwnerCopies({ page: listed, identity: undefined, onChoices: () => { events.push('choices'); } });
  const choice = createLiveOwnerCopyChoice({
    account: {} as OwnerAccount, originalId: 'original', canOpenOwner: true, lifetime: life, copies,
    inspection: { revision: async () => ({ role, reviewed: {
      identity: { ...A, revision }, originalId: 'original', keyId: 'key', grantPresent: role !== null, content: { title: '', text: '', format: 'plain' }, ...(originalDeleted ? { originalDeleted } : {}),
    } }) },
    busy: () => state.busy, refresh: () => { events.push('refresh'); }, tell: text => { events.push(text); },
  });
  return { life, events, state, copies, ...choice };
}

it.each([
  [{}, 'Shared revision 2. Current link: Edit. Reissue to get a new copyable link.'],
  [{ role: 'view' }, 'Shared revision 2. Current link: View. Reissue to get a new copyable link.'],
  [{ role: null }, 'Shared revision 2. No active link.'],
  [{ revision: LIVE_REVISION_MAX }, `Shared revision ${LIVE_REVISION_MAX}. Revision limit reached. Revoke the old link before explicitly continuing; local recovery, history and Save Back remain available. Current link: Edit.`],
  [{ role: null, originalDeleted: true }, 'Shared revision 2. Original deleted: links permanently revoked. Recover this revision or a retained history version as a separate local document.'],
] as const)('tells the current state of %o', async (found, text) => {
  const { check, events } = setup({ found });
  await check(opener);
  expect(events).toEqual([text]);
});

it('does not ask for a reissue while the link can be copied here', async () => {
  const { check, events, copies } = setup();
  copies.share({ identity: A, href: '#secret', role: 'edit' }, listedCopy('a'));
  events.length = 0;
  await check(opener);
  expect(events).toEqual(['Shared revision 2. Current link: Edit.']);
});

it('pages through the listing', async () => {
  const last = { copies: [listedCopy('c')], next: null };
  const { nextPage, firstPage, copies, events, life } = setup();
  vi.mocked(listOwnedLiveCopies).mockResolvedValueOnce(last).mockResolvedValueOnce({ copies: [], next: null });
  await nextPage(opener);
  expect(listOwnedLiveCopies).toHaveBeenLastCalledWith({}, 'original', B.id, life.signal, life.active);
  expect(copies.selected().identity?.id).toBe('c'.repeat(32));
  await nextPage(opener); // the last one
  expect(listOwnedLiveCopies).toHaveBeenCalledOnce();
  await firstPage(opener);
  expect(listOwnedLiveCopies).toHaveBeenLastCalledWith({}, 'original', undefined, life.signal, life.active);
  expect(events).toEqual(['choices', expect.stringMatching(/^Select a working copy/), 'choices', expect.stringMatching(/^No working copies on this page/)]);
});

it('keeps the shown listing when the next one fails or arrives after the end', async () => {
  const { firstPage, copies, life } = setup();
  vi.mocked(listOwnedLiveCopies).mockRejectedValueOnce(new Error('offline'));
  await expect(firstPage(opener)).rejects.toThrow('offline');
  vi.mocked(listOwnedLiveCopies).mockImplementationOnce(async () => { life.end(); return { copies: [], next: null }; });
  await expect(firstPage(opener)).rejects.toThrow('ended');
  expect(copies.selected().page).toBe(page);
});

it('selects a copy, shows it and says what comes next', () => {
  const { choose, events, copies } = setup();
  choose(A.id);
  choose(B.id);
  choose('');
  expect(events).toEqual([
    'choices', 'refresh', 'Working copy selected. Check its current shared state before making changes. To edit with guests, open the owner Edit window below.',
    'choices', 'refresh', 'Working copy selected. Check its current shared state before making changes.',
    'choices', 'refresh', 'New separate working copy selected. Existing links remain unchanged.',
  ]);
  expect(copies.selected().identity).toBeUndefined();
});

it('shows the selected copy again for a choice that is not listed', () => {
  const { choose, events, copies } = setup();
  choose(A.id);
  events.length = 0;
  choose('f'.repeat(32));
  expect(events).toEqual(['choices']);
  expect(copies.selected().identity).toEqual(A);
});

it('selects nothing during an action, after the end or without a listing', () => {
  const busy = setup(), over = setup();
  busy.state.busy = true;
  over.life.end();
  busy.choose(A.id);
  over.choose(A.id);
  const none = setup();
  const unlisted = createLiveOwnerCopies({ page: undefined, identity: undefined, onChoices: () => undefined });
  none.copies.selected = unlisted.selected;
  none.choose('');
  expect([...busy.events, ...over.events, ...none.events]).toEqual([]);
});
