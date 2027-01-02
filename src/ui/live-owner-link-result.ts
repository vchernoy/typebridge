/**
 * Live Share owner controls: what becomes of a request that makes, replaces or continues a link.
 * It keeps the new link and its copy, or forgets what can't be confirmed, and says so without the
 * link itself.
 */
import type { LiveOwnerResult } from '../account/live-share-owner';
import type { LiveMode } from '../view/live-document-session';
import type { LiveOwnerCopies } from './live-owner-copies';
import type { LiveOwnerLifetime } from './live-owner-lifetime';

/** Every link expires 24 hours after it was made. */
export const LIVE_LINK_MS = 24 * 60 * 60 * 1000;

/** `continuedFrom` is the closed copy that the request continues as a new one. */
export type ReportLinkResult = (result: LiveOwnerResult, permission: LiveMode, continuedFrom?: string) => void;

function failureText(kind: Exclude<LiveOwnerResult['kind'], 'shared'>, continuing: boolean): string {
  switch (kind) {
    case 'unavailable': return continuing
      ? 'Continuation could not be confirmed. The old copy stays closed; a new copy may already exist. Refresh the working-copy list before another action.'
      : 'Link creation or change could not be confirmed. It may have committed; check the shared state before another action.';
    case 'owner-limit': return 'The account has reached its working-copy limit (16). No new copy was created. Keep the latest local copy or explicitly Save Back; existing history is retained.';
    case 'revision-limit': return 'This copy reached its revision limit. Revoke its link then explicitly continue as a new working copy, or recover/Save Back.';
    case 'key-changed': return 'No link was created: this account’s encryption key was replaced on another device or page. Lock the account in Settings → Account, unlock it with the new recovery code, then open these controls again.';
    case 'conflict': return continuing
      ? 'Continuation unavailable or already created. Refresh the working copies and review the selected source; nothing was overwritten.'
      : 'Saved source changed before the action. Check and review it again.';
    default: return 'Owner access unavailable. Unlock your account and reopen these controls.';
  }
}

function sharedText(permission: LiveMode, continuing: boolean, canOpenOwner: boolean): string {
  const made = continuing
    ? 'New working copy continuation created. The old closed copy and its retained history remain separate. Copy the fresh link explicitly; the original is unchanged.'
    : `${permission === 'edit' ? 'Edit' : 'View'} link created. Copy it only for recipients you trust. The original is unchanged.`;
  return made + (permission === 'edit' && canOpenOwner ? ' To edit with guests, open the owner Edit window below.' : '');
}

export function createLinkResultReport(deps: {
  originalId: string;
  now: () => number;
  canOpenOwner: boolean;
  lifetime: Pick<LiveOwnerLifetime, 'ensure'>;
  copies: Pick<LiveOwnerCopies, 'selected' | 'share' | 'moveTo' | 'forgetGrant'>;
  tell: (text: string) => void;
}): ReportLinkResult {
  const { copies } = deps;
  return (result, permission, continuedFrom) => {
    deps.lifetime.ensure();
    if (result.kind === 'shared') {
      const madeAt = deps.now();
      copies.share({ identity: result.identity, href: result.href, role: permission }, {
        ...result.identity, originalId: deps.originalId, role: permission, grantPresent: true, expiresAt: madeAt + LIVE_LINK_MS, updatedAt: madeAt,
        continuedFrom: continuedFrom ?? null, continuedTo: null,
      });
      deps.tell(sharedText(permission, !!continuedFrom, deps.canOpenOwner));
      return;
    }
    if (result.kind === 'unavailable') {
      // The server may have accepted it, but no link came back. Keep only the attempted copy's
      // identity, which is no secret, so that the owner can read, reissue or revoke it.
      if (result.attemptedIdentity && !copies.selected().identity) copies.moveTo(result.attemptedIdentity);
      copies.forgetGrant();
    }
    deps.tell(failureText(result.kind, !!continuedFrom));
  };
}
