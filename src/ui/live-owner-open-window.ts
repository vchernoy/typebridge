/**
 * Live Share owner controls: opens the shared copy in an owner window of its own. The window is
 * reserved within the press, as browsers block popups opened later, then gets the copy's identity
 * once the current state is read, never a link or a key. Unless it takes the copy, it is closed.
 */
import type { LiveIdentity } from '../account/live-share-protocol';
import type { LiveMode } from '../view/live-document-session';
import type { PendingOwnerWindow } from '../view/live-owner-window';
import type { LiveOwnerInspection } from './live-owner-inspection';
import type { LiveOwnerLifetime } from './live-owner-lifetime';

/** Opens the copy itself, without a reserved window. */
export type OpenOwner = (identity: LiveIdentity, mode: LiveMode, signal: AbortSignal) => Promise<boolean>;
export type PrepareOwnerWindow = (options: { enabled: () => boolean; signal: AbortSignal }) => PendingOwnerWindow | undefined;

export function createOwnerWindowOpener(deps: {
  originalId: string;
  keyId: string;
  lifetime: Pick<LiveOwnerLifetime, 'active' | 'ensure' | 'signal'>;
  inspection: Pick<LiveOwnerInspection, 'revision'>;
  prepareOwnerWindow: PrepareOwnerWindow | undefined;
  openOwner: OpenOwner | undefined;
  tell: (text: string) => void;
}): (mode: LiveMode) => Promise<void> {
  const { lifetime, tell, prepareOwnerWindow, openOwner } = deps;
  return async mode => {
    // Nothing may be awaited before this.
    const reserved = prepareOwnerWindow?.({ enabled: lifetime.active, signal: lifetime.signal });
    if (prepareOwnerWindow && !reserved) { tell('Owner window could not be opened. Allow the popup and try again.'); return; }
    let delivered = false;
    try {
      const { reviewed, role } = await deps.inspection.revision();
      lifetime.ensure();
      if (!role) { tell('The link is closed or expired. Reissue it before opening an active owner window.'); return; }
      if (reserved) {
        delivered = await reserved.handoff({ identity: reviewed.identity, originalId: deps.originalId, keyId: deps.keyId, mode });
        tell(delivered ? 'Owner window ready. Sign in and unlock independently there; the shared document is not open yet.' : 'Owner window handoff could not be confirmed. Try again.');
      } else if (openOwner) {
        delivered = await openOwner(reviewed.identity, mode, lifetime.signal);
        tell(delivered ? `Owner ${mode === 'edit' ? 'Edit' : 'View'} window opened.` : 'Owner window could not be opened.');
      }
    } finally {
      if (!delivered) reserved?.cancel();
    }
  };
}
