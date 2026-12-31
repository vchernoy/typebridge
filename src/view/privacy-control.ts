/**
 * What shows the shown document's privacy (#257): the per-document Autosave checkbox, the private
 * marker that follows it, and the Autosave status message.
 */
import { documentAutosaveChecked, privateSessionOn } from '../editor/privacy';
import type { StatusLine } from '../ui/status-line';
import type { EditorState } from './editor-state';

export type PrivacyControlDeps = {
  autosave: HTMLInputElement;
  privateMarker: HTMLElement;
  embedded: boolean;
  syncIdentity?: () => void;
};

export type PrivacyControl = {
  checked: () => boolean;
  /** Changes the checkbox alone; the marker follows with syncPrivateMarker. */
  setChecked: (on: boolean) => void;
  /** Locks the checkbox while a change runs; syncAutosaveControl unlocks it. */
  lock: () => void;
  refocus: () => void;
  syncPrivateMarker: () => void;
  mirrorFromDocument: () => void;
  /** Says `text`, unless storage has a problem that must stay visible. */
  announce: (text: string) => void;
};

export function createPrivacyControl(state: EditorState, status: StatusLine, deps: PrivacyControlDeps): PrivacyControl {
  function syncPrivateMarker(): void {
    deps.privateMarker.hidden = deps.autosave.checked;
    deps.syncIdentity?.();
  }

  return {
    checked: () => deps.autosave.checked,
    setChecked: on => { deps.autosave.checked = on; },
    lock: () => { deps.autosave.disabled = true; },
    refocus: () => {
      if (deps.embedded) return;
      try { deps.autosave.focus({ preventScroll: true }); } catch { /* ignore */ }
    },
    syncPrivateMarker,
    mirrorFromDocument: () => {
      const session = privateSessionOn();
      deps.autosave.checked = documentAutosaveChecked(state.active, session);
      syncPrivateMarker();
    },
    announce: text => {
      if (state.storageProblem) status.setSaveStatus(status.riskText(), 'failure');
      else status.setSaveStatus(text);
    },
  };
}
