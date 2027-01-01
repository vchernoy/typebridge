/**
 * Deleting the saved copy of a document that went private (#257 follow-up): asks Keep/Delete, then
 * erases the stored row under this window's ownership fence, its change records and its backups.
 * The text stays in the window.
 */
import { deleteStoredDraft, EditOwnershipLostError } from '../editor/indexeddb';
import { askConfirmChoice } from '../ui/confirm-dialog';
import type { StatusLine } from '../ui/status-line';
import type { EditorState } from './editor-state';
import type { DocumentSignal } from './signals';
import type { Workspace } from './workspace';

export const SHORT_LINKS_NOT_CLEARED = 'Saved copy deleted, but its short links could not be cleared from this browser. Try Clear local data.';

export type SavedCopyDeletionDeps = {
  /** Gets focus back when the question closes. */
  autosave: HTMLElement;
  workspace: Pick<Workspace, 'setDirty'>;
  transferFrozen: () => boolean;
  saver: { drainChanges: () => Promise<void> };
  abandonChangeRun: () => void;
  refreshDrafts: () => Promise<void>;
  loseOwnership: () => void;
  postSignal: (type: DocumentSignal['type'], documentId: string, revision: number) => void;
  /**
   * Drop journal and reload-backup entries for this document after Delete saved copy, and the
   * short links that open it. False when those links are still in this browser.
   */
  clearDocumentBackups: (documentId: string) => boolean;
  documentCleared?: (id: string) => void;
};

export type SavedCopyDeletion = {
  /**
   * Offer Keep/Delete after going private; `confirmed` deletes without asking. When true,
   * `skipAutosaveOff` means a status message was already announced that must not be replaced by
   * AUTOSAVE_OFF (#260 Codex P1 / P2).
   */
  offerDeleteSavedCopy: (confirmed?: boolean) => Promise<{ skipAutosaveOff: boolean }>;
};

export function createSavedCopyDeletion(state: EditorState, status: StatusLine, deps: SavedCopyDeletionDeps): SavedCopyDeletion {
  /** After the stored row is gone. False when the document's short links are still in this browser. */
  function forgetSavedCopy(targetId: string, targetRevision: number): boolean {
    const linksCleared = deps.clearDocumentBackups(targetId);
    if (targetRevision >= 1) deps.postSignal('deleted', targetId, targetRevision);
    if (state.active.id === targetId) {
      state.active = { ...state.active, revision: 0, private: true };
      deps.workspace.setDirty(true);
    }
    return linksCleared;
  }

  function reportDeleted(linksCleared: boolean, refreshed: boolean, confirmed: boolean): { skipAutosaveOff: boolean } {
    // Clear saved data checks what is left and says so itself.
    if (!linksCleared && !confirmed) {
      status.announceAction(SHORT_LINKS_NOT_CLEARED, { kind: 'failure', keepConflict: true });
      return { skipAutosaveOff: true };
    }
    if (!refreshed) {
      status.announceAction('Saved copy deleted, but the document list could not be refreshed', { keepConflict: true });
      return { skipAutosaveOff: true };
    }
    return { skipAutosaveOff: false };
  }

  async function offerDeleteSavedCopy(confirmed = false): Promise<{ skipAutosaveOff: boolean }> {
    if (state.active.revision < 1) return { skipAutosaveOff: false };
    // Bind deletion to this document before any await — defense if a switch somehow races the gate.
    const targetId = state.active.id;
    const targetRevision = state.active.revision;
    const targetOwnership = state.ownership;
    if (!targetOwnership || targetOwnership.documentId !== targetId) return { skipAutosaveOff: false };
    const deleteSaved = confirmed || await askConfirmChoice({
      title: 'Delete the saved copy?',
      message: 'Delete the saved copy of this document? Keep saved copy leaves it in your Documents list. Its older versions are deleted either way: private documents keep no history.',
      confirmLabel: 'Delete saved copy',
      cancelLabel: 'Keep saved copy',
      returnFocus: deps.autosave,
    });
    if (!deleteSaved) return { skipAutosaveOff: false };
    try {
      if (!state.db || targetOwnership.documentId !== targetId) throw new Error('Storage unavailable');
      if (state.active.id !== targetId || state.ownership !== targetOwnership || state.editBlock || deps.transferFrozen() || state.transitioning) {
        throw new Error('Document changed');
      }
      // Stop new records and drain already queued appends before erasing them (#270 P0).
      deps.abandonChangeRun();
      await deps.saver.drainChanges();
      // Keep the fence until deletion commits; the clear action then releases it.
      if (!await deleteStoredDraft(state.db, targetId, targetRevision, await targetOwnership.writeFence())) {
        throw new Error('Draft changed');
      }
      const linksCleared = forgetSavedCopy(targetId, targetRevision);
      status.clearNotices();
      if (confirmed) deps.documentCleared?.(targetId);
      // Deletion is durable; list refresh failure must not look like a failed delete (#260 Codex P2).
      const refreshed = await deps.refreshDrafts().then(() => true, () => false);
      return reportDeleted(linksCleared, refreshed, confirmed);
    } catch (error) {
      if (error instanceof EditOwnershipLostError) deps.loseOwnership();
      status.announceAction('Could not delete saved document; current text is kept', { keepConflict: true });
      return { skipAutosaveOff: true };
    }
  }

  return { offerDeleteSavedCopy };
}
