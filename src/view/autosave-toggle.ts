/**
 * Per-document Autosave / private switch for the shown document (#257 step 1).
 *
 * Unchecked means this document is private. The global private session is a separate Settings
 * control (`typebridge.autosave.v1`); while it is on, this checkbox is forced off and disabled.
 * Prefs sync shares only the global value; document switches update the checkbox from the
 * target document's flag. Going private offers Keep/Delete of the saved copy (#257 follow-up).
 */
import {
  PRIVATE_SWITCH_FLAG_FAILED,
  PRIVATE_SWITCH_SAVE_FAILED,
  privateNow,
  privateSessionOn,
} from '../editor/privacy';
import {
  EditOwnershipLostError,
  updateDocumentPrivateFlag,
  type StoredDraft,
} from '../editor/indexeddb';
import { AUTOSAVE_OFF } from '../editor/status';
import type { StatusLine } from '../ui/status-line';
import { createClearDocumentData } from './clear-document-data';
import type { EditorState } from './editor-state';
import { createPrivacyControl } from './privacy-control';
import { createPrivacyTransition } from './privacy-transition';
import { createSavedCopyDeletion } from './saved-copy-deletion';
import type { LastBeforePrivacyOptions, SaveResult } from './saver';
import type { DocumentSignal } from './signals';
import type { Workspace } from './workspace';
import { createWritableSnapshot } from './writable-snapshot';

export { SHORT_LINKS_NOT_CLEARED } from './saved-copy-deletion';

export type AutosaveToggleDeps = {
  syncIdentity?: () => void;
  documentCleared?: (id: string) => void;
  autosave: HTMLInputElement;
  privateMarker: HTMLElement;
  workspace: Workspace;
  viewMode: boolean;
  embedded: boolean;
  transferFrozen: () => boolean;
  controlBlocked: () => boolean;
  journalEdit: () => void;
  persist: () => Promise<SaveResult>;
  /**
   * One last full save of a frozen pre-privacy snapshot. Pass the content revision from the
   * freeze moment, not after awaits. `markPrivate` true for the per-document toggle; false for
   * the global private session (#257 follow-up).
   */
  persistLastBeforePrivate: (
    frozen: StoredDraft,
    frozenContentRevision: number,
    options?: LastBeforePrivacyOptions,
  ) => Promise<SaveResult>;
  snapshot: () => StoredDraft;
  changeLogProtects: () => boolean;
  saver: {
    cancel: () => void;
    inFlight: () => Promise<SaveResult> | undefined;
    drainChanges: () => Promise<void>;
  };
  abandonChangeRun: () => void;
  refreshDrafts: () => Promise<void>;
  renderDrafts: () => void;
  loseOwnership: () => void;
  postSignal: (type: DocumentSignal['type'], documentId: string, revision: number) => void;
  /**
   * Drop journal and reload-backup entries for this document after Delete saved copy, and the
   * short links that open it. False when those links are still in this browser.
   */
  clearDocumentBackups: (documentId: string) => boolean;
  /** Re-evaluate disabled state after a toggle (session / ownership / transitioning). */
  syncAutosaveControl: () => void;
};

export function createAutosaveToggle(state: EditorState, status: StatusLine, deps: AutosaveToggleDeps) {
  const transition = createPrivacyTransition();
  const control = createPrivacyControl(state, status, deps);
  const writable = createWritableSnapshot(state, deps);
  const savedCopy = createSavedCopyDeletion(state, status, deps);
  const { clearSavedData } = createClearDocumentData(state, { ...deps, control, transition, savedCopy, finish });
  /** Last session preference that finished applying (for CustomEvent + storage dedupe). */
  let appliedSessionOn: boolean | undefined;

  function finish(refocus: boolean): void {
    transition.end();
    deps.syncAutosaveControl();
    if (refocus) control.refocus();
    const queued = transition.takeQueuedSession();
    if (queued !== undefined) void applySessionChange(queued);
  }

  /**
   * Apply a per-document Autosave change (local UI). `enabled` true = leave private.
   */
  async function applyDocumentChange(enabled: boolean): Promise<void> {
    if (transition.active()) return;
    if (deps.controlBlocked()) return;
    if (privateSessionOn()) {
      // Global session owns privacy; checkbox cannot enable saving.
      control.mirrorFromDocument();
      deps.syncAutosaveControl();
      return;
    }
    const wantPrivate = !enabled;
    if (wantPrivate && state.active.private) {
      control.mirrorFromDocument();
      return;
    }
    if (!wantPrivate && !state.active.private && control.checked()) return;

    transition.begin();
    control.lock();
    try {
      if (wantPrivate) await goPrivate();
      else await leavePrivate();
    } finally {
      finish(true);
    }
  }

  /**
   * Last save of dirty text typed while writes were still allowed, without setting the
   * document `private` flag (#257 switching steps / follow-up item 1).
   * Returns whether that last save failed so callers can warn instead of announcing a clean
   * Autosave-off (#260 Codex P1).
   */
  async function lastSaveBeforeSession(): Promise<{ saveFailed: boolean }> {
    if (state.active.revision === 0) {
      // A cancelled/aborted first save has no post-commit identity callback. Wait so the
      // session finally can release its reservation/fence after saver.inFlight clears.
      const pending = deps.saver.inFlight();
      if (pending) await pending;
      return { saveFailed: false };
    }
    if (state.active.private || !deps.workspace.dirty()) return { saveFailed: false };
    const canSave = !deps.viewMode && !deps.transferFrozen() && state.editBlock === '';
    if (!canSave) return { saveFailed: false };
    // Prefer the last may-write boundary: delayed `storage` can run after post-private typing
    // already landed in the field while mayWrite() already returned false (#260 P1).
    const { frozen, frozenContentRevision } = writable.take();
    const pending = deps.saver.inFlight();
    if (pending) await pending;
    let freezeTarget = frozen;
    if (state.active.id !== frozen.id) {
      freezeTarget = {
        ...frozen,
        id: state.active.id,
        revision: state.active.revision,
      };
    }
    try { await deps.saver.drainChanges(); } catch { /* may already be failing */ }
    const result = await deps.persistLastBeforePrivate({
      ...freezeTarget,
      updatedAt: Date.now(),
    }, frozenContentRevision, { markPrivate: false });
    deps.abandonChangeRun();
    return { saveFailed: !result.saved };
  }

  /** Global private-session preference changed (Settings / host prefs sync). */
  async function applySessionChange(sessionOn: boolean): Promise<void> {
    if (transition.active()) {
      if (sessionOn) {
        control.setChecked(false);
        deps.saver.cancel();
        control.syncPrivateMarker();
      }
      transition.queueSession(sessionOn);
      return;
    }
    // Echo after the transition already finished (second of CustomEvent / storage).
    if (appliedSessionOn === sessionOn) {
      control.mirrorFromDocument();
      deps.syncAutosaveControl();
      return;
    }
    transition.begin(sessionOn);
    try {
      control.mirrorFromDocument();
      if (sessionOn) {
        deps.saver.cancel();
        // Lock the per-document control while the last pre-session save runs (same as goPrivate).
        if (!deps.controlBlocked()) control.lock();
        if (!deps.controlBlocked()) {
          status.clearNotices();
          const { saveFailed } = await lastSaveBeforeSession();
          // Match goPrivate: do not paper over a failed last-save with AUTOSAVE_OFF (#260 P1).
          if (saveFailed) {
            status.announceAction(PRIVATE_SWITCH_SAVE_FAILED, { keepConflict: true });
          } else {
            control.announce(AUTOSAVE_OFF);
          }
        } else {
          status.showSaveState();
        }
        return;
      }
      // Session turned off: per-document flag decides.
      writable.forget();
      if (!control.checked()) {
        status.showSaveState();
        return;
      }
      writable.note();
      const canSave = !deps.viewMode && !deps.transferFrozen() && state.editBlock === '';
      if (!canSave) {
        status.showSaveState();
        return;
      }
      status.clearNotices();
      if (deps.workspace.dirty()) {
        status.showSaving();
        deps.journalEdit();
        void deps.persist();
      } else {
        control.announce('Autosave on');
      }
    } finally {
      deps.syncIdentity?.();
      appliedSessionOn = sessionOn;
      finish(false);
    }
  }

  async function goPrivate(): Promise<void> {
    const wasDirty = deps.workspace.dirty();
    const changeLogCovered = deps.changeLogProtects();
    const frozen = deps.snapshot();
    // Capture with the freeze: awaits below can bump the revision via private typing (#257 P0).
    const frozenContentRevision = deps.workspace.contentRevision();
    // 1. Switch immediately.
    state.active = { ...state.active, private: true };
    control.setChecked(false);
    deps.saver.cancel();
    control.syncPrivateMarker();
    deps.renderDrafts();
    // Drop stale conflict/action chrome; an in-flight save may re-announce after await.
    status.clearNotices();

    // A first transaction may already have committed even though our frozen revision is zero.
    // Preserve its fence until it settles, then decide whether this is still a never-saved document.
    const pending = deps.saver.inFlight();
    if (pending) await pending;
    state.active = { ...state.active, private: true };
    control.setChecked(false);
    control.syncPrivateMarker();
    if (state.active.revision < 1) {
      deps.abandonChangeRun();
      control.announce(AUTOSAVE_OFF);
      return;
    }
    // Only the identity/revision follow the completed commit; fields and content revision stay frozen.
    const freezeTarget = { ...frozen, id: state.active.id, revision: state.active.revision };
    try { await deps.saver.drainChanges(); } catch { /* may already be failing */ }

    const result = await deps.persistLastBeforePrivate({
      ...freezeTarget,
      private: true,
      updatedAt: Date.now(),
    }, frozenContentRevision, { markPrivate: true });
    deps.abandonChangeRun();

    let warnSave = false;
    let warnFlag = false;

    if (!result.saved) {
      // Flag-only update under the ownership fence when the full save failed.
      let flagOk = false;
      try {
        if (state.db && state.ownership && state.ownership.documentId === state.active.id
          && state.active.revision >= 1) {
          const fence = await state.ownership.writeFence();
          const flag = await updateDocumentPrivateFlag(
            state.db, state.active.id, true, state.active.revision, fence,
          );
          if (flag.ok) {
            // A flag-only commit carries the old stored content, not newer private format actions.
            state.active = { ...flag.draft, format: state.active.format };
            flagOk = true;
          }
        }
      } catch (error) {
        if (error instanceof EditOwnershipLostError) deps.loseOwnership();
      }

      if (!flagOk) {
        warnFlag = true;
      } else if (wasDirty && (!changeLogCovered || !deps.changeLogProtects()) && !state.storageProblem) {
        // Re-check after awaits: a conflict copy drops held change records (#257 P1).
        warnSave = true;
      }
    }

    const { skipAutosaveOff } = await savedCopy.offerDeleteSavedCopy();

    if (warnFlag) {
      status.announceAction(PRIVATE_SWITCH_FLAG_FAILED, { keepConflict: true });
      return;
    }
    if (warnSave) {
      status.announceAction(PRIVATE_SWITCH_SAVE_FAILED, { keepConflict: true });
      return;
    }
    // Keep delete-failure / list-refresh feedback visible (#260 Codex P1).
    if (skipAutosaveOff) return;
    control.announce(AUTOSAVE_OFF);
  }

  async function leavePrivate(): Promise<void> {
    const contentDirty = deps.workspace.dirty();
    state.active = { ...state.active, private: false };
    control.setChecked(true);
    control.syncPrivateMarker();

    const canSave = !deps.viewMode && !deps.transferFrozen() && state.editBlock === '';
    if (!canSave) {
      status.showSaveState();
      return;
    }
    status.clearNotices();
    if (state.active.revision >= 1 || contentDirty) {
      deps.workspace.setDirty(true);
      status.showSaving();
      deps.journalEdit();
      // Do not hold the toggle gate for the whole save — same as historical Autosave-on.
      void deps.persist().then(result => {
        if (result.saved && !contentDirty) control.announce('Autosave on');
        else if (!result.saved) status.showSaveState();
      });
      return;
    }
    control.announce('Autosave on');
  }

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
