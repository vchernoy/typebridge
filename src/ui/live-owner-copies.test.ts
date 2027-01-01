import { expect, it, vi } from 'vitest';
import type { OwnedLiveCopyPage } from '../account/live-share-discovery';
import { createLiveOwnerCopies, startingIdentity } from './live-owner-copies';
import { listedCopy, liveIdentity } from './live-owner-test-fixtures';

const A = liveIdentity('a'), B = liveIdentity('b');
const page: OwnedLiveCopyPage = { copies: [listedCopy('a'), listedCopy('b', { role: 'view' })], next: null };
const HREF = '/editor.html?live=1#live=1.secret';

function setup(start: { page?: OwnedLiveCopyPage; identity?: typeof A } = { page }) {
  const onChoices = vi.fn();
  return { onChoices, ...createLiveOwnerCopies({ page: start.page, identity: start.identity, onChoices }) };
}
/** A made link of copy a. */
function shared() {
  const copies = setup();
  copies.share({ identity: A, href: HREF, role: 'edit' }, listedCopy('a'));
  return copies;
}

it('starts with the given copy, otherwise with the only listed one', () => {
  const only = { copies: [listedCopy('a')], next: null }, invalid = { ...B, id: 'no id' };
  expect(startingIdentity(B, only)).toEqual(B);
  expect(startingIdentity(undefined, only)).toEqual(A);
  expect(startingIdentity(invalid, only)).toEqual(A);
  expect(startingIdentity(invalid, page)).toBeUndefined();
  expect(startingIdentity(undefined, undefined)).toBeUndefined();
});

it('knows the listed permission and archive of the first copy, without an event', () => {
  const copies = setup({ page: { copies: [listedCopy('a', { role: null, grantPresent: false, originalDeleted: true })], next: null }, identity: A });
  expect(copies.selected()).toMatchObject({ identity: A, role: null, archived: true });
  expect(setup({ page, identity: B }).selected()).toMatchObject({ role: 'view', archived: false });
  expect(copies.onChoices).not.toHaveBeenCalled();
});

it('gives the link only to who asks for it, not with what is shown', () => {
  const copies = shared();
  expect(copies.link()).toEqual({ identity: A, href: HREF, role: 'edit' });
  expect(copies.selected()).toMatchObject({ identity: A, role: 'edit', linkRole: 'edit' });
  expect(JSON.stringify(copies.selected())).not.toContain('secret');
});

it.each([
  ['an observation of another epoch', c => c.observe({ ...A, revision: 3, epoch: 2 }, { role: 'edit', grantPresent: true, archived: false })],
  ['an observation of another generation', c => c.observe({ ...A, generation: 'c'.repeat(32) }, { role: 'edit', grantPresent: true, archived: false })],
  ['an observation with another permission', c => c.observe(A, { role: 'view', grantPresent: true, archived: false })],
  ['an observation without a link', c => c.observe(A, { role: null, grantPresent: false, archived: false })],
  ['another selected copy', c => c.select(B.id)],
  ['a new separate copy', c => c.select('')],
  ['another listing, even of the same copy', c => c.showPage({ copies: [listedCopy('a')], next: null })],
  ['a change whose outcome is unknown', c => c.forgetGrant()],
  ['a closed link', c => c.dropLink()],
  ['the end', c => c.clear()],
] satisfies [string, (copies: ReturnType<typeof shared>) => void][])('drops the link after %s', (_name, change) => {
  const copies = shared();
  change(copies);
  expect(copies.link()).toBeUndefined();
  expect(copies.selected().linkRole).toBeUndefined();
});

it('keeps the link while its copy is only written to, selected again or not found in the list', () => {
  const copies = shared();
  copies.observe({ ...A, revision: 3 }, { role: 'edit', grantPresent: true, archived: false });
  copies.select(A.id);
  expect(copies.select('f'.repeat(32))).toBe(false);
  expect(copies.link()?.href).toBe(HREF);
  expect(copies.selected().identity?.revision).toBe(3);
});

it('does not bring back an outdated listed state by selecting the copy again', () => {
  const copies = setup();
  copies.select(A.id);
  copies.observe({ ...A, revision: 9 }, { role: null, grantPresent: false, archived: true });
  copies.select(B.id);
  expect(copies.selected()).toMatchObject({ identity: B, role: 'view', archived: false });
  copies.select(A.id);
  expect(copies.selected()).toMatchObject({ identity: { ...A, revision: 9 }, role: null, archived: true });

  copies.select(B.id);
  copies.forgetGrant();
  copies.select('');
  expect(copies.selected()).toMatchObject({ identity: undefined, role: null, archived: false });
  copies.select(B.id);
  expect(copies.selected().role).toBeNull();
});

it('trusts a new listing over what was observed before it', () => {
  const copies = setup();
  copies.select(A.id);
  copies.forgetGrant();
  copies.showPage(page);
  expect(copies.selected().identity).toBeUndefined(); // several copies: the owner chooses
  copies.select(A.id);
  expect(copies.selected().role).toBe('edit');
  copies.showPage({ copies: [listedCopy('b', { role: null, originalDeleted: true })], next: null });
  expect(copies.selected()).toMatchObject({ identity: B, role: null, archived: true });
  copies.showPage({ copies: [], next: null });
  expect(copies.selected()).toMatchObject({ identity: undefined, role: null, archived: false });
});

it('lists a new copy once and marks the copy it continues', () => {
  const copies = setup({ page: { copies: [listedCopy('a')], next: null }, identity: A });
  const row = listedCopy('b', { continuedFrom: A.id });
  expect(copies.continued(A.id)).toBe(false);
  copies.share({ identity: B, href: HREF, role: 'view' }, row);
  copies.share({ identity: B, href: HREF, role: 'view' }, row);
  expect(copies.selected().page?.copies.map(copy => [copy.id, copy.continuedTo])).toEqual([[A.id, B.id], [B.id, null]]);
  expect(copies.continued(A.id)).toBe(true);
  expect(copies.continued(B.id)).toBe(false);
  expect(page.copies[0]!.continuedTo).toBeNull();
});

it.each([
  ['the same head', A, true],
  ['a later revision', { ...A, revision: 3, commitId: 'd'.repeat(32) }, true],
  ['another commit of the same revision', { ...A, commitId: 'd'.repeat(32) }, false],
  ['an older revision', { ...A, revision: 1 }, false],
  ['an older epoch', { ...A, revision: 4, epoch: 0 }, false],
  ['another generation', { ...A, generation: 'd'.repeat(32) }, false],
  ['another copy', B, false],
])('tells whether %s can follow the known head', (_name, head, follows) => {
  const copies = setup({ page, identity: A });
  expect(copies.follows(head)).toBe(follows);
  copies.select('');
  expect(copies.follows(head)).toBe(true);
});

it('asks to show the choices again after every change of the listing or the head, and after a refused choice', () => {
  const copies = setup();
  copies.select(A.id);
  copies.moveTo({ ...A, revision: 3 });
  copies.observe({ ...A, revision: 4 }, { role: 'edit', grantPresent: true, archived: false });
  copies.share({ identity: A, href: HREF, role: 'edit' }, listedCopy('a'));
  copies.showPage(page);
  copies.select('unknown');
  expect(copies.onChoices).toHaveBeenCalledTimes(6);
  copies.forgetGrant();
  copies.dropLink();
  copies.clear();
  expect(copies.onChoices).toHaveBeenCalledTimes(6);
});
