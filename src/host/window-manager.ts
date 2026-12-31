/**
 * #175 step 5–6: free/stacked window manager for the host page.
 * Owns chrome (title bar, resize), tiling, layout mode, Focus maximize — never document text.
 */
import { editorWindowApi } from '../view/embed-api';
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
import { createWindowActions } from './window-actions';
import { createWindowArrangement } from './window-arrangement';
import { confirmModalOpen, createWindowCycle } from './window-cycle';
import { createWindowDrag } from './window-drag';
import { connectWindowFrame } from './window-frame';
import { handleMoveKey } from './window-keyboard';
import { createWindowShell } from './window-shell';
import { createWindowShells } from './window-shells';

export type WindowManagerDeps = {
  root: HTMLElement;
  toolbar: HTMLElement;
  /** Build the iframe src for a window id (embed mode; may include saved document id). */
  editorSrc: (windowId: string, documentId?: string) => string;
  /** Validated ?open= target for the primary window only when no saved layout exists. */
  initialDocumentId?: string;
  storage?: Storage;
  /** Ask the iframe whether it is safe to close (unsaved/private prompts). */
  prepareClose: (frame: HTMLIFrameElement) => Promise<boolean>;
  /** After prepareClose succeeds, arm discard/unload suppression before removing the iframe. */
  commitClose?: (frame: HTMLIFrameElement) => void | Promise<void>;
  /** prepareClose succeeded but this close will not commit (e.g. last-window race); thaw the editor. */
  cancelClose?: (frame: HTMLIFrameElement) => void;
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
  let storage: Storage | undefined = deps.storage;
  if (storage === undefined) {
    try { storage = localStorage; } catch { storage = undefined; }
  }

  const viewport = (): ViewportSize => viewportOf(deps.root);
  const arrangement = createWindowArrangement(viewport);
  /** Close already preparing or committing — ignore duplicate close clicks (#254 Codex P1). */
  const closeInFlight = new Set<string>();
  const shells = createWindowShells(deps.root);
  const probeDocumentId = (id: string): string | undefined => {
    const frame = shells.get(id)?.frame;
    return frame && deps.readDocumentId ? deps.readDocumentId(frame) : undefined;
  };
  let disposed = false;
  const persistence = createLayoutPersistence({ storage, arrangement, probeDocumentId });
  const persist = persistence.save;
  const chrome = createHostChrome({ root: deps.root, toolbar: deps.toolbar, arrangement, shells });
  const actions = createWindowActions({ arrangement, shells, chrome, persistence });
  const { cycle, onHostKey } = createWindowCycle({ arrangement, shells, actions });
  const drag = createWindowDrag({ root: deps.root, viewport, arrangement, actions, save: persist });

  const currentMode = (preference?: LayoutModePreference): EffectiveLayoutMode => (
    effectiveLayoutMode(preference || readLayoutModePreference(storage), detectLayoutCapabilities())
  );
  const refreshMode = (preference?: LayoutModePreference): void => { actions.setMode(currentMode(preference)); };

  const mountWindow = (win: HostWindowLayout): void => {
    const activate = (): void => { actions.activate(win.id); };
    const shell = createWindowShell(win.id, {
      mode: arrangement.mode,
      activate,
      cycleFocus: backward => { cycle(win.id, backward); },
    });
    shells.add(win.id, shell);
    shell.place(win);
    shell.element.addEventListener('pointerdown', activate);
    shell.titleField.applyChromeTitle(shell.titleField.title.value);
    connectWindowFrame({
      frame: shell.frame,
      titleField: shell.titleField,
      src: deps.editorSrc(win.id, win.documentId),
      hostFocus: arrangement.hostFocus,
      isActive: () => arrangement.activeId() === win.id,
      activate,
      cycleFocus: backward => { cycle(undefined, backward); },
    });
    drag.attach(win.id, shell);
    shell.moveHandle.addEventListener('keydown', event => {
      handleMoveKey(win.id, event, { viewport, arrangement, actions, save: persist });
    });
    shell.closeBtn.addEventListener('click', () => { void api.closeWindow(win.id); });
  };

  const mountWindows = (initial: HostWindowLayout[]): void => {
    arrangement.start(initial);
    for (const win of initial) mountWindow(win);
    chrome.syncToolbar();
  };

  let pendingFocusId: string | undefined;

  const boot = (): void => {
    const saved = persistence.read();
    if (saved?.windows.length) {
      mountWindows(restoredWindows(saved.windows, viewport(), currentMode()));
      pendingFocusId = saved.focusWindowId;
      return;
    }
    mountWindows([primaryWindow(viewport(), deps.initialDocumentId)]);
    persist();
  };

  const onResize = (): void => {
    refreshMode();
    actions.fitToNewSize();
  };

  const hasExistingEditor = (windowId: string, documentId: string, source: Window): boolean => {
    if (disposed || persistence.stopped() || !documentId || arrangement.isClosing(windowId)
        || closeInFlight.has(windowId) || confirmModalOpen(shells)) return false;
    const shell = shells.get(windowId);
    if (!arrangement.has(windowId) || !shell?.frame.isConnected || !shell.element.isConnected
        || shell.frame.contentWindow !== source) return false;
    try {
      // Deliberately no layout/sessionStorage fallback: those can name an old
      // document while the iframe is loading, switching or unavailable.
      return editorWindowApi(shell.frame.contentWindow)?.__typebridgeStoredDocumentId?.() === documentId;
    } catch { return false; }
  };

  const api: WindowManager = {
    windows: () => arrangement.windows().slice(),
    hasExistingEditor,
    activateExistingEditor: (windowId, documentId, source) => {
      if (!hasExistingEditor(windowId, documentId, source)) return false;
      actions.show(windowId);
      return true;
    },
    openDocumentIds: (exceptWindowId?: string) => {
      const ids: string[] = [];
      for (const win of arrangement.windows()) {
        if (exceptWindowId && win.id === exceptWindowId) continue;
        if (win.documentId) ids.push(win.documentId);
      }
      return ids;
    },
    openTitles: (exceptWindowId?: string) => {
      const titles: string[] = [];
      for (const win of arrangement.windows()) {
        if (exceptWindowId && win.id === exceptWindowId) continue;
        const shell = shells.get(win.id);
        const hooks = editorWindowApi(shell?.frame.contentWindow);
        if (hooks?.__typebridgeStoredDocumentId?.() === '') continue;
        const fromChrome = shell?.titleField.title.value.trim();
        if (fromChrome) {
          titles.push(fromChrome);
          continue;
        }
        try {
          const fromFrame = hooks?.__typebridgeGetTitle?.()?.trim();
          if (fromFrame) titles.push(fromFrame);
        } catch { /* Mid-navigation. */ }
      }
      return titles;
    },
    addWindow: (documentId?: string) => {
      // Closing windows still occupy their shells/frames until commit finishes — do not reuse or overflow.
      if (arrangement.hostFocus() || arrangement.isFull()) return undefined;
      const win = arrangement.open(documentId);
      mountWindow(win);
      if (arrangement.mode() === 'stacked') {
        arrangement.stack();
        shells.place(arrangement.windows());
      }
      actions.activate(win.id);
      chrome.showMode();
      persist();
      return win.id;
    },
    openDocument: (documentId: string) => {
      // The window's current document (it may have switched since the layout was saved).
      const shownIn = (win: HostWindowLayout): string | undefined => probeDocumentId(win.id) ?? win.documentId;
      // A restored Focus would refuse a new window although fewer than the cap are open, and
      // its one maximized window cannot be closed (#246 review): show the copy outside Focus.
      if (arrangement.hostFocus()) api.setHostFocusMode(false);
      const existing = arrangement.windows().find(win => shownIn(win) === documentId);
      if (existing) { actions.activate(existing.id); return 'shown'; }
      // The primary window, still starting without a document (a first visit: no saved layout or
      // remembered document), opens the newest saved one, which is this copy (view/boot.ts;
      // other windows open a fresh document). Load the copy there instead of opening it twice
      // (#246 review).
      const unassigned = arrangement.windows().find(win => win.id === 'main' && shownIn(win) === undefined);
      if (unassigned) {
        arrangement.setDocument(unassigned.id, documentId);
        const frame = shells.get(unassigned.id)?.frame;
        if (frame) frame.src = deps.editorSrc(unassigned.id, documentId);
        actions.activate(unassigned.id);
        persist();
        return 'shown';
      }
      return api.addWindow(documentId) ? 'opened' : 'full';
    },
    closeWindow: async (id: string) => {
      if (arrangement.windows().length <= 1) return false;
      // Coalesce duplicate close clicks: a second prepare must not cancelClose the first's
      // in-flight commit and thaw the editor while removal is still committed (#254 Codex P1).
      if (arrangement.isClosing(id) || closeInFlight.has(id)) return false;
      closeInFlight.add(id);
      try {
        const frame = shells.get(id)?.frame;
        if (frame) {
          try {
            if (frame.contentDocument && frame.contentDocument.readyState !== 'complete') {
              return false;
            }
          } catch { /* Cross-origin unexpectedly — fall through to prepareClose. */ }
          const ok = await deps.prepareClose(frame);
          if (!ok) return false;
          // Another close may have finished while we awaited consent — never drop the last window.
          if (arrangement.windows().length <= 1 || !arrangement.has(id)) {
            // prepareClose may have left editors frozen for discard; thaw the surviving window (#254).
            deps.cancelClose?.(frame);
            return false;
          }
          // Reserve before awaiting commit: commitClose is async (discard cleanup), and without a
          // reservation two closes of the final pair can both pass the check above then both remove
          // their iframes, leaving zero windows (#254 Codex P1). The id stays reserved so
          // addWindow cannot mint/reuse it while shells/frames still hold the closing iframe (#254).
          const reserved = arrangement.startClosing(id);
          chrome.syncToolbar();
          try {
            await deps.commitClose?.(frame);
          } catch (error) {
            arrangement.cancelClosing(reserved);
            chrome.syncToolbar();
            deps.cancelClose?.(frame);
            throw error;
          }
        } else if (arrangement.windows().length <= 1 || !arrangement.has(id)) {
          return false;
        } else {
          arrangement.startClosing(id);
          chrome.syncToolbar();
        }
        if (arrangement.hostFocus() && arrangement.activeId() === id) chrome.returnFocusChrome();
        shells.remove(id);
        arrangement.finishClosing(id);
        if (arrangement.hostFocus() && arrangement.activeId() === id) {
          // Closing the Focus window exits Focus — restore remaining windows first so
          // earlier F6 maximize cycles do not leave full-viewport leftovers (Codex P1).
          arrangement.leaveFocus();
          chrome.syncEmbeddedFocus(false);
        }
        if (arrangement.activeId() === id) {
          // Prefer the frontmost remaining window (not the first in the list) so free-layout
          // stacking and the next F6 origin stay aligned with what the user sees.
          const topmost = arrangement.topmost();
          if (topmost) actions.markActive(topmost.id);
          else arrangement.setActive('main');
        }
        // Drop scoped session keys after the iframe is gone. prepareClose only returns
        // true for a clean close or an explicit discard, so pendingDraft is safe to
        // remove here — and doing it *after* unload beats a pagehide that recreates it.
        try {
          const marker = `::w:${id}`;
          const writingMarker = `w:${id}.`;
          const remove: string[] = [];
          for (let i = 0; i < sessionStorage.length; i++) {
            const key = sessionStorage.key(i);
            if (!key) continue;
            if (key.includes(marker) || key.includes(writingMarker)) remove.push(key);
          }
          for (const key of remove) sessionStorage.removeItem(key);
          sessionStorage.removeItem(`typebridge.pendingDraft.v1${marker}`);
        } catch { /* Blocked sessionStorage — layout still closes. */ }
        if (arrangement.mode() === 'stacked' && !arrangement.hostFocus()) arrangement.stack();
        shells.place(arrangement.windows());
        chrome.showMode();
        persist();
        return true;
      } finally {
        closeInFlight.delete(id);
      }
    },
    tileSideBySide: actions.tileSideBySide,
    tileStacked: actions.tileStacked,
    layoutMode: arrangement.mode,
    refreshLayoutMode: () => { refreshMode(); },
    cycleFocus: () => { cycle(); },
    renameWindow: id => { shells.get(id)?.titleField.startRename(); },
    setHostFocusMode: actions.setHostFocus,
    stopPersistenceForStorageClear: persistence.stop,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      drag.dispose();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pagehide', onPersistDocumentIds);
      stopActiveDraft();
      window.removeEventListener('typebridge-layout-mode', onLayoutModeEvent as EventListener);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onHostHidden);
      document.removeEventListener('keydown', onHostKey);
      for (const mq of mediaQueries) mq.removeEventListener('change', onCapabilityChange);
      rootObserver?.disconnect();
      arrangement.dropFocus();
      chrome.returnFocusChrome();
      shells.clear();
    },
  };

  deps.toolbar.querySelector('[data-host-action="new-window"]')
    ?.addEventListener('click', () => { api.addWindow(); });
  deps.toolbar.querySelector('[data-host-action="tile-side"]')
    ?.addEventListener('click', () => { api.tileSideBySide(); });
  deps.toolbar.querySelector('[data-host-action="tile-stack"]')
    ?.addEventListener('click', () => { api.tileStacked(); });

  const onPersistDocumentIds = (): void => { persist(); };
  const onHostHidden = (): void => {
    if (document.visibilityState === 'hidden') onPersistDocumentIds();
  };
  const onLayoutModeEvent = (event: Event): void => {
    const detail = (event as CustomEvent<{ preference?: LayoutModePreference }>).detail;
    refreshMode(detail?.preference);
  };
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== 'typebridge.host.layoutMode.v1') return;
    refreshMode();
  };
  const onCapabilityChange = (): void => { refreshMode(); };
  const mediaQueries = typeof matchMedia === 'function'
    ? [
      matchMedia('(max-width: 640px)'),
      matchMedia('(any-pointer: fine)'),
      matchMedia('(hover: hover)'),
    ]
    : [];

  window.addEventListener('resize', onResize);
  window.addEventListener('pagehide', onPersistDocumentIds);
  const stopActiveDraft = listenForActiveDraft({ arrangement, shells, persistence });
  window.addEventListener('typebridge-layout-mode', onLayoutModeEvent as EventListener);
  window.addEventListener('storage', onStorage);
  document.addEventListener('visibilitychange', onHostHidden);
  document.addEventListener('keydown', onHostKey);
  for (const mq of mediaQueries) mq.addEventListener('change', onCapabilityChange);
  // Update notice / toolbar reflow change host-root without a window resize.
  const rootObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => { onResize(); })
    : undefined;
  rootObserver?.observe(deps.root);

  boot();
  arrangement.rememberSize();
  refreshMode();
  // Mark the initial active shell without raising z-order or persisting — restoring a free-layout
  // session must keep the saved z-order (Codex P1: activating `main` hid a front `w2`).
  const focusId = pendingFocusId && arrangement.has(pendingFocusId) ? pendingFocusId : undefined;
  const bootActive = focusId ?? arrangement.topmost()?.id;
  if (bootActive) actions.markActive(bootActive);
  if (focusId) api.setHostFocusMode(true, focusId);
  return api;
}
