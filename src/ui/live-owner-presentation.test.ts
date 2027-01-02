import { expect, it } from 'vitest';
import { LIVE_REVISION_MAX } from '../account/live-share-protocol';
import type { SelectedLiveCopy } from './live-owner-copies';
import { copyChoices, listingNotice, liveOwnerView, recommendsOwnerEdit } from './live-owner-presentation';
import { listedCopy, liveIdentity } from './live-owner-test-fixtures';

const A = liveIdentity('a'), capped = liveIdentity('a', { revision: LIVE_REVISION_MAX });
const selected = (changes: Partial<SelectedLiveCopy> = {}): SelectedLiveCopy => (
  { page: undefined, identity: A, role: 'edit', archived: false, linkRole: undefined, ...changes });
const offered = (copy: SelectedLiveCopy, canOpenOwner = true) => Object.entries(liveOwnerView(copy, canOpenOwner, false).offered)
  .filter(([, on]) => on).map(([control]) => control).join(' ');

it.each([
  ['no copy', selected({ identity: undefined, role: null }), 'create'],
  ['a copy without a link made here', selected(), 'check revoke reissue history saveBack ownerEdit ownerView'],
  ['a link made here', selected({ linkRole: 'view' }), 'check copy revoke reissue history saveBack ownerEdit ownerView'],
  ['the revision limit', selected({ identity: capped, linkRole: 'edit' }), 'check revoke keepLatest continueCopy history saveBack ownerView'],
  ['the revision limit, already continued', selected({ identity: capped, page: { copies: [listedCopy('a', { continuedTo: 'b'.repeat(32) })], next: null } }),
    'check revoke keepLatest history saveBack ownerView firstPage'],
  ['a deleted original', selected({ archived: true, role: null }), 'check keepLatest history'],
  ['a deleted original at the revision limit', selected({ archived: true, role: null, identity: capped }), 'check keepLatest history'],
  ['a listing with more pages', selected({ identity: undefined, role: null, page: { copies: [], next: 'a'.repeat(32) } }), 'create firstPage nextPage'],
])('offers with %s only what can be done', (_name, copy, controls) => {
  expect(offered(copy)).toBe(controls);
});

it('hides recovery until it is needed, the listing without one, and owner windows that cannot be opened', () => {
  expect(liveOwnerView(selected(), true, false)).toMatchObject({ keepLatestHidden: true, continueCopyHidden: true, listingHidden: true, windowsHidden: false });
  expect(liveOwnerView(selected({ identity: capped }), true, false)).toMatchObject({ keepLatestHidden: false, continueCopyHidden: false });
  expect(liveOwnerView(selected({ archived: true }), true, false)).toMatchObject({ keepLatestHidden: false, continueCopyHidden: true });
  expect(liveOwnerView(selected({ identity: undefined }), true, false).windowsHidden).toBe(true);
  expect(liveOwnerView(selected(), false, false).windowsHidden).toBe(true);
  expect(offered(selected(), false)).not.toContain('owner');
});

it('hides nothing that it offers, so the focus can go to whatever is enabled (#806)', () => {
  const pages = [undefined, { copies: [listedCopy('a', { continuedTo: 'b'.repeat(32) })], next: 'a'.repeat(32) }];
  for (const page of pages) for (const identity of [undefined, A, capped]) for (const archived of [false, true]) for (const canOpenOwner of [false, true]) {
    const view = liveOwnerView(selected({ page, identity, archived }), canOpenOwner, false), { offered: on } = view;
    expect(view.keepLatestHidden && on.keepLatest).toBe(false);
    expect(view.continueCopyHidden && on.continueCopy).toBe(false);
    expect(view.listingHidden && (on.firstPage || on.nextPage)).toBe(false);
    expect(view.windowsHidden && (on.ownerEdit || on.ownerView)).toBe(false);
  }
});

it('names the permission of the copyable link, not of the listed one', () => {
  const label = (linkRole: 'view' | 'edit' | undefined) => liveOwnerView(selected({ linkRole }), true, false).copyLinkLabel;
  expect([label('view'), label('edit'), label(undefined)]).toEqual(['Copy View link', 'Copy Edit link', 'Copy link']);
});

it('recommends owner Edit only for a copy that guests can edit now', () => {
  expect(recommendsOwnerEdit(selected(), true)).toBe(true);
  for (const copy of [selected({ role: 'view' }), selected({ role: null }), selected({ archived: true }), selected({ identity: capped }), selected({ identity: undefined })]) {
    expect(recommendsOwnerEdit(copy, true)).toBe(false);
    expect(liveOwnerView(copy, true, false)).toMatchObject({ recommendEdit: false, windowsHeading: 'Open the shared working copy' });
  }
  expect(recommendsOwnerEdit(selected(), false)).toBe(false);
  expect(liveOwnerView(selected(), true, false).windowsHeading).toBe('Next: edit the shared working copy');
});

it('explains owner windows by the first thing that stands in the way', () => {
  const help = (changes: Partial<SelectedLiveCopy>) => liveOwnerView(selected(changes), true, false).windowsHelp;
  expect(help({ archived: true, identity: capped, role: null })).toMatch(/^The original was deleted/);
  expect(help({ identity: capped, role: null })).toMatch(/^The copy reached its revision limit/);
  expect(help({ role: null })).toMatch(/^An active link is required/);
  expect(help({ role: 'view' })).toContain('Guests with a View link can follow edits, but cannot edit.');
  expect(help({ role: 'edit' })).not.toContain('Guests with a View link');
});

it('describes the listed copies, with the last known revision of the selected one', () => {
  const copies = [
    listedCopy('a'),
    listedCopy('b', { role: null, grantPresent: true, continuedFrom: 'c'.repeat(32), revision: LIVE_REVISION_MAX }),
    listedCopy('c', { role: null, grantPresent: false, continuedTo: 'b'.repeat(32), originalDeleted: true }),
  ];
  expect(copyChoices({ copies, next: null }, { ...A, revision: 7 })).toEqual([
    { value: '', label: 'New separate working copy' },
    { value: 'a'.repeat(32), label: 'Copy …aaaaaaaa · revision 7 · edit at listing · 1970-01-01T00:00:00.000Z' },
    { value: 'b'.repeat(32), label: `Copy …bbbbbbbb · revision ${LIVE_REVISION_MAX} · revision limit · expired at listing · continued from …cccccccc · 1970-01-01T00:00:00.000Z` },
    { value: 'c'.repeat(32), label: 'Copy …cccccccc · revision 2 · revoked at listing · archived; continued as …bbbbbbbb · original deleted; permanently archived · 1970-01-01T00:00:00.000Z' },
  ]);
  expect(copyChoices({ copies: [], next: null }, A)).toEqual([
    { value: '', label: 'New separate working copy' }, { value: A.id, label: 'Current copy …aaaaaaaa · revision 2' },
  ]);
  expect(listingNotice({ copies, next: A.id })).toContain('Use Next page');
  expect(listingNotice({ copies, next: null })).toContain('Last page');
});
