/**
 * The shown document's own Autosave switch (#257): going private with one last save of the text
 * frozen at the switch, and leaving private. The Private session preference is session-privacy.ts.
 */
import { EditOwnershipLostError, updateDocumentPrivateFlag, type StoredDraft } from '../editor/indexeddb';
import { PRIVATE_SWITCH_FLAG_FAILED, PRIVATE_SWITCH_SAVE_FAILED, privateSessionOn } from '../editor/privacy';
import { AUTOSAVE_OFF } from '../editor/status';
import type { StatusLine } from '../ui/status-line';
import type { EditorState } from './editor-state';
import type { PrivacyControl } from './privacy-control';
import type { PrivacyTransition } from './privacy-transition';
import type { SavedCopyDeletion } from './saved-copy-deletion';
import type { LastBeforePrivacyOptions, SaveResult } from './saver';
import type { Workspace } from './workspace';

/** What a last save before privacy needs from the page. */
export type LastSaveHooks = {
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
  saver: {
    cancel: () => void;
    inFlight: () => Promise<SaveResult> | undefined;
    drainChanges: () => Promise<void>;
  };
  abandonChangeRun: () => void;
};

export type DocumentPrivacyHooks = LastSaveHooks & {
  workspace: Pick<Workspace, 'dirty' | 'setDirty' | 'contentRevision'>;
  controlBlocked: () => boolean;
  journalEdit: () => void;
  persist: () => Promise<SaveResult>;
  snapshot: () => StoredDraft;
  changeLogProtects: () => boolean;
  renderDrafts: () => void;
  loseOwnership: () => void;
  /** Re-evaluate disabled state after a toggle (session / ownership / transitioning). */
  syncAutosaveControl: () => void;
};

export type DocumentPrivacyDeps = DocumentPrivacyHooks & {
  control: PrivacyControl;
  transition: Pick<PrivacyTransition, 'active' | 'begin'>;
  savedCopy: SavedCopyDeletion;
  canSave: () => boolean;
  /** Ends the change and unlocks the checkbox. */
  finish: (refocus: boolean) => void;
};

export type DocumentPrivacy = {
  /** Apply a per-document Autosave change (local UI). `enabled` true = leave private. */
  applyDocumentChange: (enabled: boolean) => Promise<void>;
};

export function createDocumentPrivacy(state: EditorState, status: StatusLine, deps: DocumentPrivacyDeps): DocumentPrivacy {
  const { control } = deps;

  /** Step 1 of going private: nothing typed from here on may be written. */
  function switchToPrivate(): void {
    state.active = { ...state.active, private: true };
    control.setChecked(false);
    deps.saver.cancel();
    control.syncPrivateMarker();
    deps.renderDrafts();
    // Drop stale conflict/action chrome; an in-flight save may re-announce after await.
    status.clearNotices();
  }

  async function goPrivate(): Promise<void> {
    const wasDirty = deps.workspace.dirty();
    const changeLogCovered = deps.changeLogProtects();
    const frozen = deps.snapshot();
    // Capture with the freeze: awaits below can bump the revision via private typing (#257 P0).
    const frozenContentRevision = deps.workspace.contentRevision();
    // 1. Switch immediately.
    switchToPrivate();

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

    const { skipAutosaveOff } = await deps.savedCopy.offerDeleteSavedCopy();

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

    if (!deps.canSave()) {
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

  return {
    applyDocumentChange: async enabled => {
      if (deps.transition.active()) return;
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

      deps.transition.begin();
      control.lock();
      try {
        if (wantPrivate) await goPrivate();
        else await leavePrivate();
      } finally {
        deps.finish(true);
      }
    },
  };
}
