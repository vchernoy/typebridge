/**
 * Live Share owner controls: what they show for the selected working copy, i.e. which controls are
 * offered, the choices of the Working copy list and the texts about owner windows. Pure; the
 * elements are in live-owner-panel.ts.
 */
import type { OwnedLiveCopy, OwnedLiveCopyPage } from '../account/live-share-discovery';
import { LIVE_REVISION_MAX, type LiveIdentity } from '../account/live-share-protocol';
import type { SelectedLiveCopy } from './live-owner-copies';

export type LiveOwnerControl =
  | 'create' | 'check' | 'copy' | 'revoke' | 'reissue' | 'keepLatest' | 'continueCopy' | 'history' | 'saveBack'
  | 'ownerEdit' | 'ownerView' | 'firstPage' | 'nextPage';

export type LiveOwnerView = {
  /** An action runs or the controls have ended: nothing can be used. */
  blocked: boolean;
  offered: Record<LiveOwnerControl, boolean>;
  keepLatestHidden: boolean;
  continueCopyHidden: boolean;
  listingHidden: boolean;
  copyLinkLabel: string;
  windowsHidden: boolean;
  windowsHeading: string;
  windowsHelp: string;
  /** Owner Edit is the next step, so its button stands out. */
  recommendEdit: boolean;
};

const UNLOCK_HELP = 'A new owner window may ask you to sign in again and requires its own unlock.';

const shortId = (id: string): string => '…' + id.slice(-8);

function choiceLabel(copy: OwnedLiveCopy, revision: number): string {
  return [
    `Copy ${shortId(copy.id)}`,
    `revision ${revision}`,
    ...(revision >= LIVE_REVISION_MAX ? ['revision limit'] : []),
    `${copy.role ?? (copy.grantPresent ? 'expired' : 'revoked')} at listing`,
    ...(copy.continuedFrom ? [`continued from ${shortId(copy.continuedFrom)}`] : []),
    ...(copy.continuedTo ? [`archived; continued as ${shortId(copy.continuedTo)}`] : []),
    ...(copy.originalDeleted ? ['original deleted; permanently archived'] : []),
    new Date(copy.updatedAt).toISOString(),
  ].join(' · ');
}

/** The choices of the Working copy list. The selected copy has its last known revision, not the listed one. */
export function copyChoices(page: OwnedLiveCopyPage, identity: LiveIdentity | undefined): { value: string; label: string }[] {
  const choices = [{ value: '', label: 'New separate working copy' }];
  for (const copy of page.copies) {
    choices.push({ value: copy.id, label: choiceLabel(copy, copy.id === identity?.id ? identity.revision : copy.revision) });
  }
  if (identity && !page.copies.some(copy => copy.id === identity.id)) {
    choices.push({ value: identity.id, label: `Current copy ${shortId(identity.id)} · revision ${identity.revision}` });
  }
  return choices;
}

export function listingNotice(page: OwnedLiveCopyPage): string {
  return page.next
    ? 'More working copies exist. Use Next page to review them.'
    : 'Last page of this listing. Refresh to discover changes made in other windows.';
}

const atRevisionLimit = (copy: SelectedLiveCopy): boolean => copy.identity?.revision === LIVE_REVISION_MAX;

/** Guests can edit this copy, so the owner should edit it too, and not the private original. */
export function recommendsOwnerEdit(copy: SelectedLiveCopy, canOpenOwner: boolean): boolean {
  return !!copy.identity && canOpenOwner && copy.role === 'edit' && !atRevisionLimit(copy) && !copy.archived;
}

function windowsHelp(copy: SelectedLiveCopy): string {
  if (copy.archived) return 'The original was deleted and this working copy is archived. Recover a separate local copy instead.';
  if (atRevisionLimit(copy)) return `The copy reached its revision limit. Owner Edit is unavailable; review the accepted copy in View if the link is active, or recover a local copy. ${UNLOCK_HELP}`;
  if (copy.role === null) return `An active link is required to open an owner window. Check shared state or reissue a closed link first. ${UNLOCK_HELP}`;
  return 'To sync with guests, edit in the owner Edit window, not the private original editor. Apply shared edits to the original only through explicit Save Back. ' +
    (copy.role === 'view' ? 'Guests with a View link can follow edits, but cannot edit. ' : '') + UNLOCK_HELP;
}

export function liveOwnerView(copy: SelectedLiveCopy, canOpenOwner: boolean, blocked: boolean): LiveOwnerView {
  const { page, archived, linkRole } = copy;
  const selected = !!copy.identity, capped = atRevisionLimit(copy);
  const continued = !!page?.copies.find(listed => listed.id === copy.identity?.id)?.continuedTo;
  const recommendEdit = recommendsOwnerEdit(copy, canOpenOwner);
  return {
    blocked,
    offered: {
      create: !selected,
      check: selected,
      copy: !!linkRole && !capped,
      revoke: selected && !archived,
      reissue: selected && !capped && !archived,
      keepLatest: capped || archived,
      continueCopy: capped && !archived && !continued,
      history: selected,
      saveBack: selected && !archived,
      ownerEdit: selected && canOpenOwner && !capped && !archived,
      ownerView: selected && canOpenOwner && !archived,
      firstPage: !!page,
      nextPage: !!page?.next,
    },
    keepLatestHidden: !capped && !archived,
    continueCopyHidden: !capped || archived,
    listingHidden: !page,
    copyLinkLabel: linkRole ? `Copy ${linkRole === 'edit' ? 'Edit' : 'View'} link` : 'Copy link',
    windowsHidden: !canOpenOwner || !selected,
    windowsHeading: recommendEdit ? 'Next: edit the shared working copy' : 'Open the shared working copy',
    windowsHelp: windowsHelp(copy),
    recommendEdit,
  };
}
