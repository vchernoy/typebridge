/**
 * Clear saved data for the shown document: after a confirmation it goes private, its saved copy is
 * deleted, and the text left in the window continues as a new private document.
 */
import { askConfirmChoice } from '../ui/confirm-dialog';
import type { EditorState } from './editor-state';
import type { PrivacyControl } from './privacy-control';
import type { PrivacyTransition } from './privacy-transition';
import type { SavedCopyDeletion } from './saved-copy-deletion';
import type { SaveResult } from './saver';
import type { Workspace } from './workspace';

export type ClearDocumentDataHooks = {
  /** Gets focus back when the page has no document menu button. */
  autosave: HTMLElement;
  workspace: Pick<Workspace, 'bumpSessionGeneration' | 'setDocumentId'>;
  controlBlocked: () => boolean;
  saver: {
    cancel: () => void;
    inFlight: () => Promise<SaveResult> | undefined;
  };
  renderDrafts: () => void;
};

export type ClearDocumentDataDeps = ClearDocumentDataHooks & {
  control: PrivacyControl;
  transition: Pick<PrivacyTransition, 'active' | 'begin'>;
  savedCopy: SavedCopyDeletion;
  /** Ends the change and unlocks the checkbox. */
  finish: (refocus: boolean) => void;
};

export type ClearDocumentData = { clearSavedData: () => Promise<void> };

export function createClearDocumentData(state: EditorState, deps: ClearDocumentDataDeps): ClearDocumentData {
  const { control } = deps;

  async function clearSavedData(): Promise<void> {
    if (deps.transition.active() || deps.controlBlocked() || state.active.revision < 1) return;
    deps.transition.begin(); control.lock();
    const id = state.active.id;
    try {
      if (!await askConfirmChoice({ title: 'Clear this document’s saved data?',
        message: 'Permanently delete this document’s saved copy, older versions, change records, crash and reload backups, and saved view metadata on this device? This cannot be undone. The text stays privately in this window until you leave.',
        confirmLabel: 'Clear saved data', cancelLabel: 'Cancel',
        returnFocus: () => deps.autosave.ownerDocument?.querySelector<HTMLElement>('#doc-menu-open') ?? deps.autosave })) return;
      if (state.active.id !== id) return;
      state.active = { ...state.active, private: true }; control.setChecked(false);
      deps.saver.cancel(); control.syncPrivateMarker();
      const pending = deps.saver.inFlight(); if (pending) await pending;
      if (state.active.id !== id) return;
      await deps.savedCopy.offerDeleteSavedCopy(true);
      if (state.active.id === id && state.active.revision === 0) {
        // Kept text is a new private scratch document, never a resurrection of the erased identity.
        const held = state.ownership; state.ownership = undefined; await held?.release();
        state.active = { ...state.active, id: crypto.randomUUID() };
        deps.workspace.bumpSessionGeneration(); deps.workspace.setDocumentId(state.active.id);
        deps.renderDrafts();
      }
      control.syncPrivateMarker();
    } finally { deps.finish(false); }
  }

  return { clearSavedData };
}
