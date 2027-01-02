import { expect, it } from 'vitest';
import type { LiveOwnerResult } from '../account/live-share-owner';
import { createLiveOwnerCopies } from './live-owner-copies';
import { createLinkResultReport, LIVE_LINK_MS } from './live-owner-link-result';
import { listedCopy, liveIdentity, testLifetime } from './live-owner-test-fixtures';

const A = liveIdentity('a'), B = liveIdentity('b', { revision: 1 });
const shared: LiveOwnerResult = { kind: 'shared', identity: B, href: '/editor.html?live=1#live=1.secret' };

function setup({ canOpenOwner = true, selected = true } = {}) {
  const life = testLifetime(), said: string[] = [];
  const copies = createLiveOwnerCopies({ page: { copies: [listedCopy('a')], next: null }, identity: selected ? A : undefined, onChoices: () => undefined });
  const report = createLinkResultReport({ originalId: 'original', now: () => 1000, canOpenOwner, lifetime: life, copies, tell: text => { said.push(text); } });
  return { life, said, copies, report };
}

it('selects the shared copy, lists it and keeps its link, without saying the link', () => {
  const { said, copies, report } = setup({ selected: false });
  report(shared, 'view');
  expect(copies.link()).toEqual({ identity: B, href: shared.href, role: 'view' });
  expect(copies.selected()).toMatchObject({ identity: B, role: 'view', linkRole: 'view' });
  expect(copies.selected().page?.copies[1]).toEqual({
    ...B, originalId: 'original', role: 'view', grantPresent: true, expiresAt: 1000 + LIVE_LINK_MS, updatedAt: 1000, continuedFrom: null, continuedTo: null,
  });
  expect(said).toEqual(['View link created. Copy it only for recipients you trust. The original is unchanged.']);
});

it('points to the owner Edit window only for an Edit link, where one can be opened', () => {
  const last = (permission: 'view' | 'edit', canOpenOwner: boolean) => {
    const { said, report } = setup({ canOpenOwner });
    report(shared, permission);
    return said[0];
  };
  expect(last('edit', true)).toBe('Edit link created. Copy it only for recipients you trust. The original is unchanged. To edit with guests, open the owner Edit window below.');
  expect(last('edit', false)).not.toContain('owner Edit window');
  expect(last('view', true)).not.toContain('owner Edit window');
});

it('marks the closed copy that was continued', () => {
  const { said, copies, report } = setup();
  report(shared, 'view', A.id);
  expect(copies.continued(A.id)).toBe(true);
  expect(copies.selected().page?.copies[1]?.continuedFrom).toBe(A.id);
  expect(said[0]).toMatch(/^New working copy continuation created/);
});

it('forgets the link when the outcome is unknown, and keeps the attempted copy if none was selected', () => {
  const first = setup({ selected: false });
  first.report({ kind: 'unavailable', attemptedIdentity: B }, 'edit');
  expect(first.copies.selected()).toMatchObject({ identity: B, role: null, linkRole: undefined });
  expect(first.said).toEqual(['Link creation or change could not be confirmed. It may have committed; check the shared state before another action.']);

  const continued = setup();
  continued.report({ kind: 'unavailable', attemptedIdentity: B }, 'edit', A.id);
  expect(continued.copies.selected()).toMatchObject({ identity: A, role: null });
  expect(continued.said[0]).toMatch(/^Continuation could not be confirmed/);
});

it.each([
  ['owner-limit', undefined, /^The account has reached its working-copy limit/],
  ['revision-limit', undefined, /^This copy reached its revision limit/],
  ['conflict', undefined, /^Saved source changed before the action/],
  ['conflict', A.id, /^Continuation unavailable or already created/],
  ['key-changed', undefined, /^No link was created: .*unlock it with the new recovery code/],
  ['denied', undefined, /^Owner access unavailable/],
] as const)('changes nothing here when the server refuses: %s', (kind, continuedFrom, text) => {
  const { said, copies, report } = setup();
  const before = copies.selected();
  report({ kind }, 'edit', continuedFrom);
  expect(copies.selected()).toEqual(before);
  expect(said[0]).toMatch(text);
});

it('keeps nothing of an answer that arrives after the end', () => {
  const { life, said, copies, report } = setup();
  life.end();
  expect(() => report(shared, 'edit')).toThrow('ended');
  expect(copies.link()).toBeUndefined();
  expect(said).toEqual([]);
});
