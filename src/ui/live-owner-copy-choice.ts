/**
 * Live Share owner controls: finds and chooses the working copy to work on. Pages through the
 * listing of the original's copies, selects one and tells its current state. Changes nothing on the
 * server.
 */
import { listOwnedLiveCopies } from '../account/live-share-discovery';
import type { OwnerAccount } from '../account/live-share-document';
import { LIVE_REVISION_MAX } from '../account/live-share-protocol';
import type { LiveOwnerAction } from './live-owner-action-gate';
import type { LiveOwnerCopies } from './live-owner-copies';
import type { LiveOwnerInspection } from './live-owner-inspection';
import type { LiveOwnerLifetime } from './live-owner-lifetime';
import { recommendsOwnerEdit } from './live-owner-presentation';

export type LiveOwnerCopyChoice = {
  check: LiveOwnerAction;
  firstPage: LiveOwnerAction;
  nextPage: LiveOwnerAction;
  /** The Working copy list changed: a listed copy's id, or '' for a new separate one. */
  choose: (id: string) => void;
};

export function createLiveOwnerCopyChoice(deps: {
  account: OwnerAccount;
  originalId: string;
  canOpenOwner: boolean;
  lifetime: Pick<LiveOwnerLifetime, 'active' | 'ensure' | 'signal'>;
  copies: Pick<LiveOwnerCopies, 'selected' | 'showPage' | 'select'>;
  inspection: Pick<LiveOwnerInspection, 'revision'>;
  /** An action runs: the selected copy can't change under it. */
  busy: () => boolean;
  refresh: () => void;
  tell: (text: string) => void;
}): LiveOwnerCopyChoice {
  const { lifetime, copies, tell } = deps;

  const check: LiveOwnerAction = async () => {
    const { reviewed, role } = await deps.inspection.revision();
    const { revision } = reviewed.identity;
    if (reviewed.originalDeleted) {
      tell(`Shared revision ${revision}. Original deleted: links permanently revoked. Recover this revision or a retained history version as a separate local document.`);
      return;
    }
    const capped = revision >= LIVE_REVISION_MAX;
    tell(`Shared revision ${revision}. ` +
      (capped ? 'Revision limit reached. Revoke the old link before explicitly continuing; local recovery, history and Save Back remain available. ' : '') +
      (role ? `Current link: ${role === 'edit' ? 'Edit' : 'View'}.` : 'No active link.') +
      (role && !copies.selected().linkRole && !capped ? ' Reissue to get a new copyable link.' : ''));
  };

  const readPage = async (after?: string): Promise<void> => {
    const page = await listOwnedLiveCopies(deps.account, deps.originalId, after, lifetime.signal, lifetime.active);
    lifetime.ensure();
    copies.showPage(page);
    tell(page.copies.length
      ? 'Select a working copy to review its current state. Existing links are not recreated or revoked by discovery.'
      : 'No working copies on this page. Refresh or create a separate copy.');
  };

  return {
    check,
    firstPage: () => readPage(),
    nextPage: async () => {
      const next = copies.selected().page?.next;
      if (next) await readPage(next);
    },
    choose: id => {
      if (!lifetime.active() || deps.busy() || !copies.selected().page) return;
      if (!copies.select(id)) return;
      deps.refresh();
      const selected = copies.selected();
      if (!selected.identity) { tell('New separate working copy selected. Existing links remain unchanged.'); return; }
      tell('Working copy selected. Check its current shared state before making changes.' +
        (recommendsOwnerEdit(selected, deps.canOpenOwner) ? ' To edit with guests, open the owner Edit window below.' : ''));
    },
  };
}
