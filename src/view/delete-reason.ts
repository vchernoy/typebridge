/**
 * Documents → Delete… is owner-only (#459): when it is disabled, say why, as a visible hint
 * under the button that is also its description and tooltip.
 */
import type { EditBlock } from './ownership';

export interface DeleteAccess {
  /** The read-only comparison window (`mode=view`). */
  viewMode: boolean;
  /** Markdown Preview is shown in this window. */
  rendered: boolean;
  editBlock: EditBlock;
  /** Editing is moving between windows for a moment; no lasting reason to show. */
  transferFrozen: boolean;
}

/** Why Delete… is disabled, or '' when there is nothing lasting to explain. */
export function deleteDisabledReason(access: DeleteAccess): string {
  if (access.viewMode) return 'Read-only view. Delete it from the window that edits it.';
  if (access.rendered) return 'Switch to Edit to delete this document.';
  if (access.transferFrozen) return '';
  switch (access.editBlock) {
    case 'busy':
    case 'lost':
      return 'Another window is editing this document.';
    case 'unsupported':
      return 'Read-only: this browser cannot lock a document for editing.';
    case 'error':
      return 'Read-only: reload to try editing again.';
    default:
      return '';
  }
}

/** Show `reason` beside a disabled Delete…; an enabled one carries no hint. */
export function showDeleteReason(reason: string): void {
  const button = document.querySelector<HTMLButtonElement>('#delete-draft');
  const hint = document.querySelector<HTMLElement>('#delete-draft-reason');
  if (!button || !hint) return;
  const text = button.disabled ? reason : '';
  if (hint.textContent !== text) hint.textContent = text;
  hint.hidden = !text;
  if (text) {
    button.title = text;
    button.setAttribute('aria-describedby', hint.id);
  } else {
    button.removeAttribute('title');
    button.removeAttribute('aria-describedby');
  }
}
