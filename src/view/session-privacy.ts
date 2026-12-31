/**
 * Applying the Private session preference to the shown document (#257): when it turns on, one last
 * save of what was typed while writes were allowed; when it turns off, the document's own flag
 * decides. Changes come from Settings, host preference sync and other tabs, often twice.
 */
import { PRIVATE_SWITCH_SAVE_FAILED } from '../editor/privacy';
import { AUTOSAVE_OFF } from '../editor/status';
import type { StatusLine } from '../ui/status-line';
import type { LastSaveHooks } from './document-privacy';
import type { EditorState } from './editor-state';
import type { PrivacyControl } from './privacy-control';
import type { PrivacyTransition } from './privacy-transition';
import type { SaveResult } from './saver';
import type { Workspace } from './workspace';
import type { WritableSnapshot } from './writable-snapshot';

export type SessionPrivacyHooks = LastSaveHooks & {
  workspace: Pick<Workspace, 'dirty'>;
  controlBlocked: () => boolean;
  journalEdit: () => void;
  persist: () => Promise<SaveResult>;
  syncIdentity?: () => void;
  syncAutosaveControl: () => void;
};

export type SessionPrivacyDeps = SessionPrivacyHooks & {
  control: PrivacyControl;
  transition: Pick<PrivacyTransition, 'active' | 'begin' | 'queueSession'>;
  writable: WritableSnapshot;
  canSave: () => boolean;
  /** Ends the change and unlocks the checkbox. */
  finish: (refocus: boolean) => void;
};

export type SessionPrivacy = {
  /** Global private-session preference changed (Settings / host prefs sync). */
  applySessionChange: (sessionOn: boolean) => Promise<void>;
};

export function createSessionPrivacy(state: EditorState, status: StatusLine, deps: SessionPrivacyDeps): SessionPrivacy {
  const { control, transition, writable } = deps;
  /** Last session preference that finished applying (for CustomEvent + storage dedupe). */
  let appliedSessionOn: boolean | undefined;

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
    if (!deps.canSave()) return { saveFailed: false };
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

  /** Session turned off: per-document flag decides. */
  function resumeSaving(): void {
    writable.forget();
    if (!control.checked()) {
      status.showSaveState();
      return;
    }
    writable.note();
    if (!deps.canSave()) {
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
  }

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
      if (!sessionOn) {
        resumeSaving();
        return;
      }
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
    } finally {
      deps.syncIdentity?.();
      appliedSessionOn = sessionOn;
      deps.finish(false);
    }
  }

  return { applySessionChange };
}
