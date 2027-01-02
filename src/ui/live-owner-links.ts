/**
 * Live Share owner controls: who can open the shared copy. Creates, copies, revokes, reissues and
 * continues its link. Each change first reads the current state and asks the owner; the old link is
 * dropped here before the request that makes it invalid, whatever becomes of that request.
 */
import { readConfirmedOriginal, readOwnedLiveRevision, type OwnerAccount, type ReviewedLiveRevision } from '../account/live-share-document';
import { continueOwnedLiveShare, createOwnedLiveShare, reissueOwnedLiveShare, revokeOwnedLiveShare } from '../account/live-share-owner';
import { LIVE_REVISION_MAX } from '../account/live-share-protocol';
import type { LiveMode } from '../view/live-document-session';
import type { AskOwner, LiveOwnerAction } from './live-owner-action-gate';
import type { LiveOwnerCopies } from './live-owner-copies';
import type { InspectedGrant, LiveOwnerInspection } from './live-owner-inspection';
import type { LiveOwnerLifetime } from './live-owner-lifetime';
import { LIVE_LINK_MS, type ReportLinkResult } from './live-owner-link-result';

const EDITOR_PATH = '/editor.html';

export type LiveOwnerLinksDeps = {
  account: OwnerAccount;
  originalId: string;
  /** This site's checked origin; a link to any other is never copied. */
  origin: string;
  now: () => number;
  lifetime: Pick<LiveOwnerLifetime, 'active' | 'ensure' | 'signal'>;
  copies: Pick<LiveOwnerCopies, 'selected' | 'link' | 'continued' | 'moveTo' | 'dropLink' | 'forgetGrant'>;
  inspection: LiveOwnerInspection;
  /** The permission chosen for the next link. */
  permission: () => LiveMode;
  ask: AskOwner;
  report: ReportLinkResult;
  tell: (text: string) => void;
  /** The only place a link goes to. */
  clipboard: (value: string) => Promise<void>;
};

export type LiveOwnerLinks = Record<'create' | 'copy' | 'revoke' | 'reissue' | 'continueCopy', LiveOwnerAction>;

const atLimit = (revision: number): boolean => revision >= LIVE_REVISION_MAX;
const named = (permission: LiveMode): string => (permission === 'edit' ? 'Edit' : 'View');

/** The whole link, or undefined when it isn't a Live Share link of this site. */
function verifiedUrl(href: string, origin: string): string | undefined {
  const url = new URL(href, origin);
  const ours = url.origin === origin && url.pathname === EDITOR_PATH && url.search === '?live=1' && url.hash.startsWith('#live=1.');
  return ours ? url.href : undefined;
}

export function createLiveOwnerLinks(deps: LiveOwnerLinksDeps): LiveOwnerLinks {
  const { account, originalId, lifetime, copies, inspection, ask, report, tell } = deps;
  const expiresAt = (): number => deps.now() + LIVE_LINK_MS;

  const create: LiveOwnerAction = async opener => {
    if (copies.selected().identity) return;
    const original = await readConfirmedOriginal(account, originalId);
    lifetime.ensure();
    const permission = deps.permission();
    if (!await ask(opener, 'Create Live Share link?', `Create a separate working copy of “${original.content.title}” at saved revision ${original.revision}. Anyone with the link can ${permission} that copy for 24 hours. Other working copies and their links remain unchanged. The original remains unchanged.`, 'Create link')) return;
    report(await createOwnedLiveShare(account, original, EDITOR_PATH, permission, expiresAt(), lifetime.signal, lifetime.active), permission);
  };

  const copy: LiveOwnerAction = async () => {
    const link = copies.link();
    if (!link) return;
    const latest = await inspection.revision();
    lifetime.ensure();
    if (atLimit(latest.reviewed.identity.revision)) {
      copies.dropLink();
      tell('Revision limit reached. This old link cannot edit; explicitly continue as a new working copy.');
      return;
    }
    if (copies.link() !== link || latest.role !== link.role || latest.reviewed.identity.epoch !== link.identity.epoch) {
      tell('This link is no longer active. Reissue a fresh one.');
      return;
    }
    const url = verifiedUrl(link.href, deps.origin);
    if (!url) {
      copies.dropLink();
      tell('Link could not be verified. Reissue it.');
      return;
    }
    // The clipboard is the only destination for the link; never a DOM value.
    lifetime.ensure();
    await deps.clipboard(url);
    lifetime.ensure();
    tell('Link copied. Anyone holding it has the selected access until expiry or revoke.');
  };

  const revoke: LiveOwnerAction = async opener => {
    const latest = await inspection.grant();
    if (!latest.reviewed.grantPresent) {
      copies.dropLink();
      tell('There is no link to revoke.');
      return;
    }
    if (!await ask(opener, 'Revoke all access?', `Stop future access through the selected link (epoch ${latest.reviewed.identity.epoch}). Any edits accepted before revocation remain in the working copy and its history. People may retain content already downloaded. The original remains unchanged.`, 'Revoke access')) return;
    // Never offer an old link after a change whose outcome is unknown.
    copies.forgetGrant();
    const result = await revokeOwnedLiveShare(account, latest.reviewed, lifetime.signal, lifetime.active);
    lifetime.ensure();
    if (result.kind === 'revoked') {
      copies.moveTo(result.identity);
      tell('Link revoked for everyone. The owner retains the shared copy and history.');
    } else report(result, deps.permission());
  };

  /** Ends the active link before its replacement. Returns the closed revision; undefined when it must not be reissued, and then the status says why. */
  const closeActiveLink = async (latest: InspectedGrant): Promise<ReviewedLiveRevision | undefined> => {
    const result = await revokeOwnedLiveShare(account, latest.reviewed, lifetime.signal, lifetime.active);
    lifetime.ensure();
    if (result.kind !== 'revoked') {
      tell('Could not confirm revocation. No new link was issued; check the shared state first.');
      return undefined;
    }
    copies.moveTo(result.identity);
    let closed: ReviewedLiveRevision;
    try {
      closed = await readOwnedLiveRevision(account, result.identity);
      lifetime.ensure();
    } catch {
      tell('Old link revoked. The new link was not issued; check the shared state.');
      return undefined;
    }
    if (closed.grantPresent || closed.originalId !== originalId) {
      tell('Old link revoked. The shared state changed; review it before reissuing.');
      return undefined;
    }
    return closed;
  };

  const readWithoutLink = async (latest: InspectedGrant): Promise<ReviewedLiveRevision> => {
    const reviewed = await readOwnedLiveRevision(account, latest.reviewed.identity);
    lifetime.ensure();
    if (reviewed.originalId !== originalId) throw new Error('Changed original binding');
    return reviewed;
  };

  const reissue: LiveOwnerAction = async opener => {
    const latest = await inspection.grant(), permission = deps.permission();
    if (latest.reviewed.originalDeleted) { tell('The original was deleted; this shared copy cannot be reissued. Recover a separate local copy.'); return; }
    if (atLimit(latest.reviewed.identity.revision)) { tell('Revision limit reached. Revoke this link then explicitly continue as a new working copy.'); return; }
    if (!await ask(opener, 'Replace Live Share link?', `Replace the selected link (epoch ${latest.reviewed.identity.epoch}) with a fresh encryption key and ${named(permission)} link for 24 hours. An active link will first be revoked for everyone; the replacement uses the latest accepted closed revision. If issuing the new link fails, there may be no active link. The working copy and original binding are preserved.`, 'Reissue link')) return;
    copies.forgetGrant();
    // The Worker deliberately permits reissue only after revoke or expiry. Do not broaden that
    // policy; these are two explicit reviewed changes, each refused if the state has changed.
    const revoking = latest.role !== null;
    const reviewed = revoking ? await closeActiveLink(latest) : await readWithoutLink(latest);
    if (!reviewed) return;
    const result = await reissueOwnedLiveShare(account, reviewed, EDITOR_PATH, permission, expiresAt(), lifetime.signal, lifetime.active);
    lifetime.ensure();
    if (revoking && result.kind !== 'shared') { tell('Old link revoked. New link not confirmed; check the shared state before trying again.'); return; }
    report(result, permission);
  };

  const continueCopy: LiveOwnerAction = async opener => {
    const latest = await inspection.revision();
    const from = latest.reviewed.identity.id;
    if (latest.reviewed.identity.revision !== LIVE_REVISION_MAX) { tell('The copy has not reached its revision limit.'); return; }
    if (latest.reviewed.originalDeleted) { tell('The original was deleted. Recover a separate local copy.'); return; }
    if (latest.reviewed.grantPresent) { tell('Explicitly revoke the old link before continuing. Its final accepted revision will remain recoverable.'); return; }
    if (copies.continued(from)) { tell('Already continued as a new working copy. Refresh and select that copy.'); return; }
    const permission = deps.permission();
    if (!await ask(opener, 'Continue from closed revision limit?', `Start a new working copy at revision 1 from the last accepted revision ${LIVE_REVISION_MAX}, with a fresh ${named(permission)} link/key for 24 hours. The old closed copy and its retained history stay separate and recoverable; its link remains revoked. Unsaved guest edits are not included. This uses one account working-copy slot; no existing copy or original is overwritten or deleted.`, 'Create continuation')) return;
    copies.dropLink();
    report(await continueOwnedLiveShare(account, latest.reviewed, EDITOR_PATH, permission, expiresAt(), lifetime.signal, lifetime.active), permission, from);
  };

  return { create, copy, revoke, reissue, continueCopy };
}
