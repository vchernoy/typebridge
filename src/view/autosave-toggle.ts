/**
 * Per-document Autosave / private switch for the shown document (#257 step 1).
 *
 * Unchecked means this document is private. The global private session is a separate Settings
 * control (`typebridge.autosave.v1`); while it is on, this checkbox is forced off and disabled.
 * Prefs sync shares only the global value; document switches update the checkbox from the
 * target document's flag. Going private offers Keep/Delete of the saved copy (#257 follow-up).
 *
 * This module puts the parts together: privacy-transition.ts (one change at a time),
 * privacy-control.ts (checkbox and marker), writable-snapshot.ts (the last text that may be
 * saved), document-privacy.ts, session-privacy.ts, saved-copy-deletion.ts and
 * clear-document-data.ts (the changes themselves).
 */
import { privateNow, privateSessionOn } from '../editor/privacy';
import type { StatusLine } from '../ui/status-line';
import { createClearDocumentData, type ClearDocumentDataHooks } from './clear-document-data';
import { createDocumentPrivacy, type DocumentPrivacyHooks } from './document-privacy';
import type { EditorState } from './editor-state';
import { createPrivacyControl, type PrivacyControlDeps } from './privacy-control';
import { createPrivacyTransition } from './privacy-transition';
import { createSavedCopyDeletion, type SavedCopyDeletionDeps } from './saved-copy-deletion';
import { createSessionPrivacy, type SessionPrivacyHooks } from './session-privacy';
import { createWritableSnapshot, type WritableSnapshotDeps } from './writable-snapshot';

export { SHORT_LINKS_NOT_CLEARED } from './saved-copy-deletion';

/** What the page provides: everything the parts ask for. */
export type AutosaveToggleDeps = PrivacyControlDeps & WritableSnapshotDeps & SavedCopyDeletionDeps
  & DocumentPrivacyHooks & SessionPrivacyHooks & ClearDocumentDataHooks & {
    viewMode: boolean;
  };

export function createAutosaveToggle(state: EditorState, status: StatusLine, deps: AutosaveToggleDeps) {
  const transition = createPrivacyTransition();
  const control = createPrivacyControl(state, status, deps);
  const writable = createWritableSnapshot(state, deps);
  const savedCopy = createSavedCopyDeletion(state, status, deps);
  const canSave = (): boolean => !deps.viewMode && !deps.transferFrozen() && state.editBlock === '';

  function finish(refocus: boolean): void {
    transition.end();
    deps.syncAutosaveControl();
    if (refocus) control.refocus();
    const queued = transition.takeQueuedSession();
    if (queued !== undefined) void applySessionChange(queued);
  }

  const parts = { control, transition, writable, savedCopy, canSave, finish };
  const { applyDocumentChange } = createDocumentPrivacy(state, status, { ...deps, ...parts });
  const { applySessionChange } = createSessionPrivacy(state, status, { ...deps, ...parts });
  const { clearSavedData } = createClearDocumentData(state, { ...deps, ...parts });

  /** After showDraft / document switch: mirror the shown document (and session). */
  function syncFromDocument(): void {
    if (transition.active()) return;
    writable.forget();
    control.mirrorFromDocument();
    if (!control.checked()) deps.saver.cancel();
    else writable.note();
  }

  /** Re-read global session after host/prefs sync, then mirror the shown document. */
  function syncFromStorage(): void {
    void applySessionChange(privateSessionOn());
  }

  return {
    clearSavedData,
    applyDocumentChange,
    applySessionChange,
    noteWritableSnapshot: writable.note,
    syncFromDocument,
    syncFromStorage,
    syncPrivateMarker: control.syncPrivateMarker,
    isPrivateNow: (): boolean => privateNow(state.active),
    isActive: transition.active,
    gate: transition.gate,
  };
}

export type AutosaveToggle = ReturnType<typeof createAutosaveToggle>;
