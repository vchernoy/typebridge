/**
 * #175 step 5–6: free/stacked window manager for the host page.
 * Owns chrome (title bar, resize), tiling, layout mode, Focus maximize — never document text.
 *
 * This file only puts the parts together: the state is in window-arrangement.ts, what it looks
 * like in host-chrome.ts and window-shells.ts, what can be done to it in window-actions.ts.
 */
import { listenForActiveDraft } from './active-draft-message';
import { createHostChrome } from './host-chrome';
import type { HostWindowLayout, ViewportSize } from './layout';
import { primaryWindow, restoredWindows } from './layout-changes';
import {
  detectLayoutCapabilities,
  effectiveLayoutMode,
  readLayoutModePreference,
  type EffectiveLayoutMode,
  type LayoutModePreference,
} from './layout-mode';
import { createLayoutPersistence } from './layout-persistence';
import { watchLayoutTriggers } from './layout-triggers';
import { createWindowActions } from './window-actions';
import { createWindowArrangement } from './window-arrangement';
import { createWindowClose, type CloseHooks } from './window-close';
import { confirmModalOpen, createWindowCycle } from './window-cycle';
import { createWindowDocuments } from './window-documents';
import { createWindowDrag } from './window-drag';
import { createWindowOpen } from './window-open';
import { createWindowShells } from './window-shells';

export type WindowManagerDeps = CloseHooks & {
  root: HTMLElement;
  toolbar: HTMLElement;
  /** Build the iframe src for a window id (embed mode; may include saved document id). */
  editorSrc: (windowId: string, documentId?: string) => string;
  /** Validated ?open= target for the primary window only when no saved layout exists. */
  initialDocumentId?: string;
  storage?: Storage;
  /** Optional document-id probe for layout persistence (never text). */
  readDocumentId?: (frame: HTMLIFrameElement) => string | undefined;
};

export type WindowManager = {
  windows: () => HostWindowLayout[];
  /** Document ids currently open in host windows (optionally excluding one window). */
  openDocumentIds: (exceptWindowId?: string) => string[];
  /** Live on-screen titles across windows (for distinct Untitled defaults). */
  openTitles: (exceptWindowId?: string) => string[];
  addWindow: (documentId?: string) => string | undefined;
  /**
   * Show a saved document: activate the window that already shows it, else open a new window
   * for it. Leaves host Focus first, so `full` only means every window is open (the cap).
   */
  openDocument: (documentId: string) => 'shown' | 'opened' | 'full';
  /** #330: verify exact live iframe identity without changing layout or focus. */
  hasExistingEditor: (windowId: string, documentId: string, source: Window) => boolean;
  /** Select only that existing editor; never open, replace or transfer a document. */
  activateExistingEditor: (windowId: string, documentId: string, source: Window) => boolean;
  closeWindow: (id: string) => Promise<boolean>;
  tileSideBySide: () => void;
  tileStacked: () => void;
  layoutMode: () => EffectiveLayoutMode;
  refreshLayoutMode: () => void;
  setHostFocusMode: (enabled: boolean, sourceWindowId?: string) => void;
  /** #175 step 11: F6 / Shift+F6 — activate the next (previous) window and focus it. */
  cycleFocus: () => void;
  /** Focus a window's title for renaming (Documents → Rename… in that window). */
  renameWindow: (id: string) => void;
  /** The global clear reload must never persist the erased layout on unload. */
  stopPersistenceForStorageClear: () => void;
  dispose: () => void;
};

function viewportOf(root: HTMLElement): ViewportSize {
  const rect = root.getBoundingClientRect();
  const width = Math.floor(rect.width);
  const height = Math.floor(rect.height);
  // Fallback only when the box is unmeasurable — do not invent a larger viewport.
  return {
    width: width > 0 ? width : MIN_FALLBACK,
    height: height > 0 ? height : MIN_FALLBACK,
  };
}

const MIN_FALLBACK = 320;

export function installWindowManager(deps: WindowManagerDeps): WindowManager {
  const { root, toolbar } = deps;
  let storage: Storage | undefined = deps.storage;
  if (storage === undefined) {
    try { storage = localStorage; } catch { storage = undefined; }
  }
  let disposed = false;

  const viewport = (): ViewportSize => viewportOf(root);
  const arrangement = createWindowArrangement(viewport);
  const shells = createWindowShells(root);
  const probeDocumentId = (id: string): string | undefined => {
    const frame = shells.get(id)?.frame;
    return frame && deps.readDocumentId ? deps.readDocumentId(frame) : undefined;
  };
  const persistence = createLayoutPersistence({ storage, arrangement, probeDocumentId });
  const { save } = persistence;
  const chrome = createHostChrome({ root, toolbar, arrangement, shells });
  const actions = createWindowActions({ arrangement, shells, chrome, persistence });
  const { cycle, onHostKey } = createWindowCycle({ arrangement, shells, actions });
  const { close, inProgress } = createWindowClose({ hooks: deps, arrangement, shells, chrome, actions, persistence });
  const drag = createWindowDrag({ root, viewport, arrangement, actions, save });
  const opener = createWindowOpen({
    editorSrc: deps.editorSrc, viewport, arrangement, shells, chrome, actions, drag, cycle, close, save,
  });
  const documents = createWindowDocuments({
    arrangement,
    shells,
    actions,
    probeDocumentId,
    load: (id, documentId) => {
      const frame = shells.get(id)?.frame;
      if (frame) frame.src = deps.editorSrc(id, documentId);
    },
    addWindow: opener.add,
    save,
    unavailable: () => disposed || persistence.stopped() || confirmModalOpen(shells),
    closing: inProgress,
  });

  const currentMode = (preference?: LayoutModePreference): EffectiveLayoutMode => (
    effectiveLayoutMode(preference || readLayoutModePreference(storage), detectLayoutCapabilities())
  );
  const refreshMode = (preference?: LayoutModePreference): void => { actions.setMode(currentMode(preference)); };

  const onToolbar = (action: string, run: () => void): void => {
    toolbar.querySelector(`[data-host-action="${action}"]`)?.addEventListener('click', run);
  };
  onToolbar('new-window', () => { opener.add(); });
  onToolbar('tile-side', actions.tileSideBySide);
  onToolbar('tile-stack', actions.tileStacked);

  const onHostHidden = (): void => {
    if (document.visibilityState === 'hidden') save();
  };
  window.addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', onHostHidden);
  document.addEventListener('keydown', onHostKey);
  const stopActiveDraft = listenForActiveDraft({ arrangement, shells, persistence });
  const stopLayoutTriggers = watchLayoutTriggers({
    root,
    onResize: () => {
      refreshMode();
      actions.fitToNewSize();
    },
    onModeChange: refreshMode,
  });

  const saved = persistence.read();
  if (saved?.windows.length) {
    opener.start(restoredWindows(saved.windows, viewport(), currentMode()));
  } else {
    opener.start([primaryWindow(viewport(), deps.initialDocumentId)]);
    save();
  }
  arrangement.rememberSize();
  refreshMode();
  // Mark the initial active shell without raising z-order or persisting — restoring a free-layout
  // session must keep the saved z-order (Codex P1: activating `main` hid a front `w2`).
  const focusId = saved?.focusWindowId && arrangement.has(saved.focusWindowId) ? saved.focusWindowId : undefined;
  const bootActive = focusId ?? arrangement.topmost()?.id;
  if (bootActive) actions.markActive(bootActive);
  if (focusId) actions.setHostFocus(true, focusId);

  return {
    windows: () => arrangement.windows().slice(),
    openDocumentIds: documents.openDocumentIds,
    openTitles: documents.openTitles,
    addWindow: opener.add,
    openDocument: documents.openDocument,
    hasExistingEditor: documents.hasExistingEditor,
    activateExistingEditor: documents.activateExistingEditor,
    closeWindow: close,
    tileSideBySide: actions.tileSideBySide,
    tileStacked: actions.tileStacked,
    layoutMode: arrangement.mode,
    refreshLayoutMode: () => { refreshMode(); },
    setHostFocusMode: actions.setHostFocus,
    cycleFocus: () => { cycle(); },
    renameWindow: id => { shells.get(id)?.titleField.startRename(); },
    stopPersistenceForStorageClear: persistence.stop,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      drag.dispose();
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onHostHidden);
      document.removeEventListener('keydown', onHostKey);
      stopActiveDraft();
      stopLayoutTriggers();
      arrangement.dropFocus();
      chrome.returnFocusChrome();
      shells.clear();
    },
  };
}
