import { captureLayoutStorage } from './layout-storage';
import { onStorageClear } from '../editor/clear-data';
/**
 * #175 step 5–6: free/stacked window manager for the host page.
 * Owns chrome (title bar, resize), tiling, layout mode, Focus maximize — never document text.
 */
import { editorWindowApi } from '../view/embed-api';
import { createWindowTitle } from './window-title';
import {
  KEYBOARD_MOVE_STEP_PX,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  clampRect,
  clampResizeRect,
  MOVE_RESTORE_THRESHOLD_PX,
  isFullscreenRect,
  readHostLayout,
  restoreForMove,
  snapRect,
  writeHostLayout,
  type HostWindowLayout,
  type ViewportSize,
  type WindowRect,
} from './layout';
import { primaryWindow, restoredWindows } from './layout-changes';
import {
  detectLayoutCapabilities,
  effectiveLayoutMode,
  readLayoutModePreference,
  type EffectiveLayoutMode,
  type LayoutModePreference,
} from './layout-mode';
import { createWindowArrangement } from './window-arrangement';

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

type DragKind =
  | {
    type: 'move';
    id: string;
    originX: number;
    originY: number;
    start: WindowRect;
    /** Full-bleed windows restore only after the pointer passes the move threshold. */
    restoreOnDrag: boolean;
    /** True once the pointer moved far enough to count as a drag (enables snap). */
    didMove: boolean;
  }
  | {
    type: 'resize';
    id: string;
    edges: { left?: boolean; right?: boolean; top?: boolean; bottom?: boolean };
    originX: number;
    originY: number;
    start: WindowRect;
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

  const layoutStorage = storage ? captureLayoutStorage(storage) : undefined;

  const viewport = (): ViewportSize => viewportOf(deps.root);
  const arrangement = createWindowArrangement(viewport);
  /** Close already preparing or committing — ignore duplicate close clicks (#254 Codex P1). */
  const closeInFlight = new Set<string>();
  const shells = new Map<string, HTMLElement>();
  /** Per-window "start renaming" actions (title bar ✎ and the Documents menu). */
  const renameHandlers = new Map<string, () => void>();
  const frames = new Map<string, HTMLIFrameElement>();
  let drag: DragKind | undefined;
  let disposed = false;
  let storageCleared = false;
  const clearedWindows = new Map<string, string>();
  onStorageClear(detail => {
    if (!detail.documentId) { storageCleared = true; return; }
    for (const id of arrangement.forgetDocument(detail.documentId)) clearedWindows.set(id, detail.documentId);
  });

  const persist = (): void => {
    if (storageCleared) return;
    writeHostLayout(arrangement.record(win => {
      const frame = frames.get(win.id);
      // Prefer a live probe; if the iframe is already gone (host unload), keep the last known id.
      const probed = frame && deps.readDocumentId ? deps.readDocumentId(frame) : undefined;
      return clearedWindows.has(win.id) ? undefined : probed ?? win.documentId;
    }), layoutStorage);
  };

  const applyShellGeometry = (win: HostWindowLayout): void => {
    const shell = shells.get(win.id);
    if (!shell) return;
    shell.style.left = `${win.x}px`;
    shell.style.top = `${win.y}px`;
    shell.style.width = `${win.w}px`;
    shell.style.height = `${win.h}px`;
    shell.style.zIndex = String(win.z);
  };

  const syncToolbar = (): void => {
    const addBtn = deps.toolbar.querySelector<HTMLButtonElement>('[data-host-action="new-window"]');
    // Closing windows still occupy slots until commit finishes (#254 optional P3).
    if (addBtn) addBtn.disabled = arrangement.isFull() || arrangement.hostFocus();
    for (const action of ['tile-side', 'tile-stack'] as const) {
      const btn = deps.toolbar.querySelector<HTMLButtonElement>(`[data-host-action="${action}"]`);
      if (btn) btn.hidden = arrangement.mode() === 'stacked' || arrangement.hostFocus();
    }
  };

  const syncEmbeddedFocusChrome = (enabled: boolean): void => {
    for (const [wid, frame] of frames) {
      try {
        const hooks = editorWindowApi(frame.contentWindow);
        const want = enabled && wid === arrangement.activeId();
        const doc = frame.contentDocument;
        const already = !!doc?.body.classList.contains('focus-mode');
        if (want === already) continue;
        // Only the focused window shows Exit focus; others stay Normal.
        hooks?.__typebridgeSetFocusMode?.(want);
      } catch { /* Unexpected cross-origin. */ }
    }
  };

  /**
   * Host Focus is two lines (#175 follow-up): the focused window's title bar carries the
   * brand, its title and ✎, the shared Latin/Кириллица switch and ⚙ Settings, and the host
   * toolbar hides. The nodes move (ids, listeners and state stay); they return on exit,
   * which is a call without a title bar.
   */
  const placeFocusChrome = (titleBar?: HTMLElement | null): void => {
    const brand = document.querySelector<HTMLElement>('body.host-page .brand');
    const modeSwitch = document.querySelector<HTMLElement>('body.host-page .mode-switch');
    const settings = document.querySelector<HTMLElement>('body.host-page #settings-open');
    if (titleBar) {
      const title = titleBar.querySelector('.host-window-title');
      const close = titleBar.querySelector('.host-window-close');
      if (brand && brand.nextElementSibling !== title) titleBar.insertBefore(brand, title);
      if (modeSwitch && settings && settings.nextElementSibling !== close) {
        titleBar.insertBefore(modeSwitch, close);
        titleBar.insertBefore(settings, close);
      }
      return;
    }
    if (brand && brand.parentElement !== deps.toolbar) deps.toolbar.prepend(brand);
    if (modeSwitch && settings && settings.parentElement !== deps.toolbar) deps.toolbar.append(modeSwitch, settings);
  };

  const applyModeChrome = (): void => {
    const mode = arrangement.mode();
    const hostFocus = arrangement.hostFocus();
    const activeId = arrangement.activeId();
    deps.root.dataset.layoutMode = mode;
    document.body.classList.toggle('host-stacked', mode === 'stacked');
    document.body.classList.toggle('host-focus-mode', hostFocus);
    for (const [wid, shell] of shells) {
      shell.classList.toggle('is-host-focused', hostFocus && wid === activeId);
      shell.hidden = hostFocus && wid !== activeId;
      const move = shell.querySelector<HTMLElement>('.host-window-move');
      if (move) {
        // Keep the title handle focusable in stacked mode for keyboard height resize.
        move.tabIndex = hostFocus ? -1 : 0;
        const titleInput = shell.querySelector<HTMLInputElement>('.host-window-title');
        const label = (titleInput?.value.trim() || titleInput?.title || 'Untitled document');
        move.setAttribute(
          'aria-label',
          mode === 'stacked'
            ? `Move window ${wid}: ${label} (Ctrl/⌘+Shift+Up/Down to resize height)`
            : `Move window ${wid}: ${label} (arrow keys; Ctrl/⌘+Shift+arrows to resize)`,
        );
      }
    }
    placeFocusChrome(hostFocus ? shells.get(activeId)?.querySelector<HTMLElement>('.host-window-titlebar') : undefined);
    syncToolbar();
  };

  const applyAllGeometry = (): void => {
    for (const win of arrangement.windows()) applyShellGeometry(win);
  };

  const refreshMode = (nextPreference?: LayoutModePreference): void => {
    const next = effectiveLayoutMode(nextPreference || readLayoutModePreference(storage), detectLayoutCapabilities());
    if (next === arrangement.mode() && deps.root.dataset.layoutMode === next) {
      applyModeChrome();
      return;
    }
    if (arrangement.changeMode(next)) applyAllGeometry();
    applyModeChrome();
    persist();
  };

  /** Sync is-active / aria-current without raising z-order or persisting. */
  const markActiveChrome = (id: string): void => {
    arrangement.setActive(id);
    for (const [wid, shell] of shells) {
      shell.classList.toggle('is-active', wid === id);
      // Regions do not support aria-selected; mark the active shell with aria-current.
      if (wid === id) shell.setAttribute('aria-current', 'true');
      else shell.removeAttribute('aria-current');
    }
  };

  const setActive = (id: string): void => {
    markActiveChrome(id);
    arrangement.raise(id);
    applyAllGeometry();
    if (arrangement.hostFocus()) {
      applyModeChrome();
      syncEmbeddedFocusChrome(true);
    }
    persist();
  };

  /** Focus the editor field, falling back to the host title when the iframe is mid-boot. */
  const focusWindowSurface = (id: string): void => {
    const frame = frames.get(id);
    const shell = shells.get(id);
    const title = shell?.querySelector<HTMLInputElement>('.host-window-title');
    try {
      const editor = frame?.contentDocument?.querySelector<HTMLElement>('#editor');
      if (editor && !(editor as HTMLTextAreaElement).disabled) {
        editor.focus();
        return;
      }
    } catch { /* Mid-navigation — fall through to title. */ }
    title?.focus();
  };

  /** True when a confirm modal is open on the host or any embedded window. */
  const confirmModalOpen = (): boolean => {
    if (document.querySelector('.confirm-backdrop, [aria-modal="true"]')) return true;
    for (const frame of frames.values()) {
      try {
        if (frame.contentDocument?.querySelector('.confirm-backdrop, [aria-modal="true"]')) {
          return true;
        }
      } catch { /* Mid-navigation. */ }
    }
    return false;
  };

  const maximizeActiveForFocus = (): void => {
    arrangement.maximizeActive();
    applyAllGeometry();
  };

  /**
   * Cycle to the next host window (DOM/layout order). Raises z-order in free mode.
   * `fromId` is the cycle origin when focus is in a window that is not yet active
   * (host title pointerdown stops shell activation).
   */
  const cycleFocus = (fromId?: string, backward = false): void => {
    if (arrangement.windows().length === 0) return;
    // Keep modal focus traps intact (discard / Edit here / private reload).
    if (confirmModalOpen()) return;
    // Cycle in the stable order windows were opened (shell order), not the layout list, which
    // free-layout activation re-sorts by z — that made F6/Shift+F6 jump unpredictably.
    const order = [...shells.keys()].filter(id => arrangement.has(id));
    if (order.length === 0) return;
    const origin = (fromId && order.includes(fromId)) ? fromId : arrangement.activeId();
    const index = order.indexOf(origin);
    const step = backward ? -1 : 1;
    const nextId = order[(index < 0 ? 0 : index + step + order.length) % order.length]!;
    setActive(nextId);
    // In host Focus, setActive only swaps visibility — apply full-viewport geometry
    // so the newly active window matches setHostFocusMode(true) maximize behavior.
    if (arrangement.hostFocus()) maximizeActiveForFocus();
    // After Focus maximize swaps the visible shell, focus on the next frame.
    window.requestAnimationFrame(() => { focusWindowSurface(nextId); });
  };

  const updateLayout = (id: string, rect: WindowRect): void => {
    arrangement.place(id, rect);
    const win = arrangement.find(id);
    if (win) applyShellGeometry(win);
  };

  const createShell = (win: HostWindowLayout): void => {
    const shell = document.createElement('section');
    shell.className = 'host-window';
    shell.dataset.windowId = win.id;
    // #175 step 11: named region for AT — aria-label tracks the document title.
    shell.setAttribute('role', 'region');
    shell.setAttribute('aria-label', `Editor window ${win.id}`);

    const titleBar = document.createElement('header');
    titleBar.className = 'host-window-titlebar';

    const moveHandle = document.createElement('div');
    moveHandle.className = 'host-window-move';
    moveHandle.tabIndex = 0;
    moveHandle.setAttribute('role', 'button');
    moveHandle.setAttribute(
      'aria-label',
      `Move window ${win.id} (arrow keys; Ctrl/⌘+Shift+arrows to resize)`,
    );

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'host-window-close';
    closeBtn.dataset.hostAction = 'close-window';
    closeBtn.setAttribute('aria-label', `Close window ${win.id}`);
    closeBtn.textContent = '×';

    const frame = document.createElement('iframe');
    frame.className = 'host-editor';
    frame.dataset.windowId = win.id;
    frame.title = 'TypeBridge editor';
    frame.allow = 'clipboard-read; clipboard-write';

    const { title, renameBtn, startRename, syncTitleEditable, applyChromeTitle } = createWindowTitle({
      windowId: win.id, shell, frame, moveHandle, closeBtn,
      mode: arrangement.mode,
      activate: () => { setActive(win.id); },
      cycleFocus: backward => { cycleFocus(win.id, backward); },
    });
    renameHandlers.set(win.id, startRename);
    titleBar.append(moveHandle, title, renameBtn, closeBtn);

    const handles: Array<[string, string]> = [
      ['n', 'top'],
      ['s', 'bottom'],
      ['e', 'right'],
      ['w', 'left'],
      ['ne', 'top-right'],
      ['nw', 'top-left'],
      ['se', 'bottom-right'],
      ['sw', 'bottom-left'],
    ];
    for (const [edge, label] of handles) {
      const handle = document.createElement('div');
      handle.className = `host-window-resize host-window-resize-${edge}`;
      handle.dataset.resize = edge;
      handle.setAttribute('aria-hidden', 'true');
      handle.title = `Resize ${label}`;
      shell.append(handle);
    }

    shell.append(titleBar, frame);
    deps.root.append(shell);
    shells.set(win.id, shell);
    frames.set(win.id, frame);
    applyShellGeometry(win);

    shell.addEventListener('pointerdown', () => { setActive(win.id); });

    // Iframe pointer/focus events do not bubble to the shell. Wire same-origin
    // content so clicking or focusing the editor still raises the window.
    const activateFromIframe = (): void => { setActive(win.id); };
    applyChromeTitle(title.value);
    const onFrameCycleKey = (event: KeyboardEvent): void => {
      if (event.key !== 'F6' || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.isComposing || event.repeat || event.defaultPrevented) return;
      event.preventDefault();
      cycleFocus(undefined, event.shiftKey);
    };

    // load + readyState=complete can both call wireFrame for the same document —
    // bind activation/F6 once per Document so F6 does not skip a window.
    let wiredDoc: Document | null = null;
    const wireFrame = (): void => {
      try {
        const doc = frame.contentDocument;
        if (!doc) return;
        if (wiredDoc !== doc) {
          wiredDoc = doc;
          doc.addEventListener('pointerdown', activateFromIframe);
          doc.addEventListener('focusin', activateFromIframe);
          // F6 inside the iframe does not bubble to the host — listen here too.
          doc.addEventListener('keydown', onFrameCycleKey);
        }
        // Hooks register at the end of the editor boot — retry briefly after load.
        // Keep refreshing title editability after hooks appear: draft init may still
        // hold the iframe title read-only for a few frames (ownership acquire).
        let attempts = 0;
        const syncHooks = (): void => {
          const hooks = editorWindowApi(frame.contentWindow);
          if (hooks?.__typebridgeGetTitle) applyChromeTitle(hooks.__typebridgeGetTitle());
          syncTitleEditable();
          if (arrangement.hostFocus()) hooks?.__typebridgeSetFocusMode?.(win.id === arrangement.activeId());
          const hooksReady = !!hooks?.__typebridgeGetTitle && (!arrangement.hostFocus() || !!hooks.__typebridgeSetFocusMode);
          const titleReady = !title.readOnly;
          if ((hooksReady && titleReady) || attempts++ >= 80) return;
          window.setTimeout(syncHooks, 50);
        };
        syncHooks();
      } catch { /* Unexpected cross-origin — chrome-only activation remains. */ }
    };
    frame.addEventListener('load', wireFrame);
    frame.src = deps.editorSrc(win.id, win.documentId);
    // Cached navigations may complete before the listener is attached.
    try {
      if (frame.contentDocument?.readyState === 'complete') wireFrame();
    } catch { /* Ignore. */ }

    moveHandle.addEventListener('pointerdown', event => {
      event.preventDefault();
      setActive(win.id);
      if (arrangement.mode() === 'stacked' || arrangement.hostFocus()) return;
      const current = arrangement.find(win.id);
      if (!current) return;
      const view = viewport();
      drag = {
        type: 'move',
        id: win.id,
        originX: event.clientX,
        originY: event.clientY,
        start: { x: current.x, y: current.y, w: current.w, h: current.h },
        restoreOnDrag: isFullscreenRect(current, view),
        didMove: false,
      };
      moveHandle.setPointerCapture(event.pointerId);
    });

    moveHandle.addEventListener('keydown', event => {
      if (arrangement.hostFocus()) return;
      const current = arrangement.find(win.id);
      if (!current) return;
      const view = viewport();
      const step = event.shiftKey && !event.ctrlKey && !event.metaKey
        ? KEYBOARD_MOVE_STEP_PX * 4
        : KEYBOARD_MOVE_STEP_PX;
      // Ctrl/⌘+Shift+Arrow resizes (avoid Alt+Arrow, which navigates history on Windows/Linux).
      const resize = (event.ctrlKey || event.metaKey) && event.shiftKey;
      if (arrangement.mode() === 'stacked') {
        // Stacked: height only — keep the title handle as the keyboard resize surface.
        if (!resize || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
        event.preventDefault();
        setActive(win.id);
        arrangement.setStackedHeight(win.id, current.h + (event.key === 'ArrowDown' ? step : -step));
        applyAllGeometry();
        persist();
        return;
      }
      // Restore full-bleed only for real moves — resize keeps the current size.
      const base = resize ? current : restoreForMove(current, view);
      let next: WindowRect | undefined;
      if (event.key === 'ArrowLeft') {
        next = resize
          ? { ...base, w: base.w - step }
          : { ...base, x: base.x - step };
      } else if (event.key === 'ArrowRight') {
        next = resize
          ? { ...base, w: base.w + step }
          : { ...base, x: base.x + step };
      } else if (event.key === 'ArrowUp') {
        next = resize
          ? { ...base, h: base.h - step }
          : { ...base, y: base.y - step };
      } else if (event.key === 'ArrowDown') {
        next = resize
          ? { ...base, h: base.h + step }
          : { ...base, y: base.y + step };
      }
      if (!next) return;
      event.preventDefault();
      setActive(win.id);
      updateLayout(win.id, clampRect(next, view));
      persist();
    });

    closeBtn.addEventListener('click', () => { void api.closeWindow(win.id); });

    shell.querySelectorAll<HTMLElement>('[data-resize]').forEach(handle => {
      handle.addEventListener('pointerdown', event => {
        event.preventDefault();
        event.stopPropagation();
        setActive(win.id);
        if (arrangement.hostFocus()) return;
        const current = arrangement.find(win.id);
        if (!current) return;
        const edge = handle.dataset.resize ?? '';
        // Phone stack: height grip only (south / south-east / south-west).
        if (arrangement.mode() === 'stacked' && !edge.includes('s')) return;
        drag = {
          type: 'resize',
          id: win.id,
          edges: arrangement.mode() === 'stacked'
            ? { bottom: true }
            : {
              left: edge.includes('w'),
              right: edge.includes('e'),
              top: edge.includes('n'),
              bottom: edge.includes('s'),
            },
          originX: event.clientX,
          originY: event.clientY,
          start: { x: current.x, y: current.y, w: current.w, h: current.h },
        };
        handle.setPointerCapture(event.pointerId);
      });
    });
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!drag) return;
    const dx = event.clientX - drag.originX;
    const dy = event.clientY - drag.originY;
    const view = viewport();
    if (drag.type === 'move') {
      const distance = Math.hypot(dx, dy);
      if (distance < MOVE_RESTORE_THRESHOLD_PX && !drag.didMove) return;
      drag.didMove = true;
      if (drag.restoreOnDrag) {
        const rootBox = deps.root.getBoundingClientRect();
        drag.start = restoreForMove(drag.start, view, {
          x: event.clientX - rootBox.left,
          y: event.clientY - rootBox.top,
        });
        drag.originX = event.clientX;
        drag.originY = event.clientY;
        drag.restoreOnDrag = false;
        updateLayout(drag.id, drag.start);
        return;
      }
      updateLayout(drag.id, clampRect({
        x: drag.start.x + dx,
        y: drag.start.y + dy,
        w: drag.start.w,
        h: drag.start.h,
      }, view));
      return;
    }
    if (arrangement.mode() === 'stacked' && drag.edges.bottom) {
      arrangement.setStackedHeight(drag.id, drag.start.h + dy);
      applyAllGeometry();
      return;
    }
    let { x, y, w, h } = drag.start;
    if (drag.edges.left) {
      const nextX = drag.start.x + dx;
      const maxX = drag.start.x + drag.start.w - MIN_WINDOW_WIDTH;
      x = Math.min(nextX, maxX);
      w = drag.start.w + (drag.start.x - x);
    }
    if (drag.edges.right) w = drag.start.w + dx;
    if (drag.edges.top) {
      const nextY = drag.start.y + dy;
      const maxY = drag.start.y + drag.start.h - MIN_WINDOW_HEIGHT;
      y = Math.min(nextY, maxY);
      h = drag.start.h + (drag.start.y - y);
    }
    if (drag.edges.bottom) h = drag.start.h + dy;
    updateLayout(drag.id, clampResizeRect({ x, y, w, h }, view, drag.edges, drag.start));
  };

  const onPointerUp = (): void => {
    if (!drag) return;
    const id = drag.id;
    const snapAfterMove = drag.type === 'move' && drag.didMove && arrangement.mode() === 'free';
    const wasResize = drag.type === 'resize';
    const current = arrangement.find(id);
    drag = undefined;
    if (!current) return;
    // Snap only after a real drag — a title-bar click must not restore or quarter-snap.
    if (snapAfterMove) {
      updateLayout(id, snapRect(current, viewport()));
      persist();
      return;
    }
    if (wasResize) {
      if (arrangement.mode() === 'stacked') {
        arrangement.fit();
        applyAllGeometry();
      }
      persist();
    }
  };

  const mountWindows = (initial: HostWindowLayout[]): void => {
    arrangement.start(initial);
    for (const win of initial) createShell(win);
    syncToolbar();
  };

  let pendingFocusId: string | undefined;

  const boot = (): void => {
    const saved = readHostLayout(layoutStorage);
    if (saved?.windows.length) {
      const mode = effectiveLayoutMode(readLayoutModePreference(storage), detectLayoutCapabilities());
      mountWindows(restoredWindows(saved.windows, viewport(), mode));
      pendingFocusId = saved.focusWindowId;
      return;
    }
    mountWindows([primaryWindow(viewport(), deps.initialDocumentId)]);
    persist();
  };

  const onResize = (): void => {
    refreshMode();
    arrangement.fitToNewSize();
    applyAllGeometry();
    persist();
  };

  const hasExistingEditor = (windowId: string, documentId: string, source: Window): boolean => {
    if (disposed || storageCleared || !documentId || arrangement.isClosing(windowId)
        || closeInFlight.has(windowId) || confirmModalOpen()) return false;
    const frame = frames.get(windowId);
    const shell = shells.get(windowId);
    if (!arrangement.has(windowId) || !frame?.isConnected || !shell?.isConnected
        || frame.contentWindow !== source) return false;
    try {
      // Deliberately no layout/sessionStorage fallback: those can name an old
      // document while the iframe is loading, switching or unavailable.
      return editorWindowApi(frame.contentWindow)?.__typebridgeStoredDocumentId?.() === documentId;
    } catch { return false; }
  };

  const api: WindowManager = {
    windows: () => arrangement.windows().slice(),
    hasExistingEditor,
    activateExistingEditor: (windowId, documentId, source) => {
      if (!hasExistingEditor(windowId, documentId, source)) return false;
      setActive(windowId);
      if (arrangement.hostFocus()) maximizeActiveForFocus();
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
        const hooks = editorWindowApi(frames.get(win.id)?.contentWindow);
        if (hooks?.__typebridgeStoredDocumentId?.() === '') continue;
        const shell = shells.get(win.id);
        const input = shell?.querySelector<HTMLInputElement>('.host-window-title');
        const fromChrome = input?.value.trim();
        if (fromChrome) {
          titles.push(fromChrome);
          continue;
        }
        try {
          const hooks = editorWindowApi(frames.get(win.id)?.contentWindow);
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
      createShell(win);
      if (arrangement.mode() === 'stacked') {
        arrangement.stack();
        applyAllGeometry();
      }
      setActive(win.id);
      applyModeChrome();
      persist();
      return win.id;
    },
    openDocument: (documentId: string) => {
      // The window's current document (it may have switched since the layout was saved).
      const shownIn = (win: HostWindowLayout): string | undefined => {
        const frame = frames.get(win.id);
        return (frame && deps.readDocumentId ? deps.readDocumentId(frame) : undefined) ?? win.documentId;
      };
      // A restored Focus would refuse a new window although fewer than the cap are open, and
      // its one maximized window cannot be closed (#246 review): show the copy outside Focus.
      if (arrangement.hostFocus()) api.setHostFocusMode(false);
      const existing = arrangement.windows().find(win => shownIn(win) === documentId);
      if (existing) { setActive(existing.id); return 'shown'; }
      // The primary window, still starting without a document (a first visit: no saved layout or
      // remembered document), opens the newest saved one, which is this copy (view/boot.ts;
      // other windows open a fresh document). Load the copy there instead of opening it twice
      // (#246 review).
      const unassigned = arrangement.windows().find(win => win.id === 'main' && shownIn(win) === undefined);
      if (unassigned) {
        arrangement.setDocument(unassigned.id, documentId);
        const frame = frames.get(unassigned.id);
        if (frame) frame.src = deps.editorSrc(unassigned.id, documentId);
        setActive(unassigned.id);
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
        const frame = frames.get(id);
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
          syncToolbar();
          try {
            await deps.commitClose?.(frame);
          } catch (error) {
            arrangement.cancelClosing(reserved);
            syncToolbar();
            deps.cancelClose?.(frame);
            throw error;
          }
        } else if (arrangement.windows().length <= 1 || !arrangement.has(id)) {
          return false;
        } else {
          arrangement.startClosing(id);
          syncToolbar();
        }
        if (arrangement.hostFocus() && arrangement.activeId() === id) placeFocusChrome();
        shells.get(id)?.remove();
        shells.delete(id);
        renameHandlers.delete(id);
        frames.delete(id);
        arrangement.finishClosing(id);
        if (arrangement.hostFocus() && arrangement.activeId() === id) {
          // Closing the Focus window exits Focus — restore remaining windows first so
          // earlier F6 maximize cycles do not leave full-viewport leftovers (Codex P1).
          arrangement.leaveFocus();
          syncEmbeddedFocusChrome(false);
        }
        if (arrangement.activeId() === id) {
          // Prefer the frontmost remaining window (not the first in the list) so free-layout
          // stacking and the next F6 origin stay aligned with what the user sees.
          const topmost = arrangement.topmost();
          if (topmost) markActiveChrome(topmost.id);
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
        applyAllGeometry();
        applyModeChrome();
        persist();
        return true;
      } finally {
        closeInFlight.delete(id);
      }
    },
    tileSideBySide: () => {
      if (arrangement.mode() === 'stacked' || arrangement.hostFocus()) return;
      arrangement.tileSideBySide();
      applyAllGeometry();
      persist();
    },
    tileStacked: () => {
      if (arrangement.mode() === 'stacked' || arrangement.hostFocus()) return;
      arrangement.tileStacked();
      applyAllGeometry();
      persist();
    },
    layoutMode: arrangement.mode,
    refreshLayoutMode: () => { refreshMode(); },
    cycleFocus: () => { cycleFocus(); },
    renameWindow: id => { renameHandlers.get(id)?.(); },
    setHostFocusMode: (enabled, sourceWindowId) => {
      if (enabled) {
        arrangement.enterFocus(sourceWindowId);
        // The host toolbar hides in Focus: measure the root after that.
        applyModeChrome();
        arrangement.fillWithActive();
        applyAllGeometry();
        applyModeChrome();
        syncEmbeddedFocusChrome(true);
        persist();
        return;
      }
      if (!arrangement.hostFocus()) return;
      arrangement.leaveFocus();
      arrangement.fit();
      applyAllGeometry();
      applyModeChrome();
      syncEmbeddedFocusChrome(false);
      persist();
    },
    stopPersistenceForStorageClear: () => { storageCleared = true; },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pagehide', onPersistDocumentIds);
      window.removeEventListener('message', onActiveDraftMessage);
      window.removeEventListener('typebridge-layout-mode', onLayoutModeEvent as EventListener);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onHostHidden);
      document.removeEventListener('keydown', onHostCycleKey);
      for (const mq of mediaQueries) mq.removeEventListener('change', onCapabilityChange);
      rootObserver?.disconnect();
      arrangement.dropFocus();
      placeFocusChrome();
      for (const shell of shells.values()) shell.remove();
      shells.clear();
      frames.clear();
    },
  };

  /** Host-chrome F6 (iframe keydowns are handled per-frame in createShell). */
  const onHostCycleKey = (event: KeyboardEvent): void => {
    if (event.key !== 'F6' || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.isComposing || event.repeat || event.defaultPrevented) return;
    event.preventDefault();
    // Move/close controls activate only on pointer — Tab into them leaves activeId stale.
    const focused = document.activeElement;
    const shell = focused instanceof Element ? focused.closest('.host-window') : null;
    const fromId = shell instanceof HTMLElement ? shell.dataset.windowId : undefined;
    cycleFocus(fromId, event.shiftKey);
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
    const onActiveDraftMessage = (event: MessageEvent): void => {
    if (event.origin !== window.location.origin) return;
    const data = event.data as {
      type?: string;
      windowId?: string;
      documentId?: string;
      title?: string;
    } | null;
    if (!data || data.type !== 'typebridge-active-draft') return;
    if (typeof data.windowId !== 'string' || typeof data.documentId !== 'string') return;
    if (!arrangement.has(data.windowId)) return;
    if (clearedWindows.has(data.windowId)) {
      if (data.documentId === clearedWindows.get(data.windowId)) return;
      clearedWindows.delete(data.windowId);
    }
    arrangement.setDocument(data.windowId, data.documentId);
    if (typeof data.title === 'string') {
      const shell = shells.get(data.windowId);
      const titleInput = shell?.querySelector<HTMLInputElement>('.host-window-title');
      const frame = frames.get(data.windowId);
      if (titleInput && frame && shell) {
        const label = data.title.trim() || 'Untitled document';
        if (document.activeElement !== titleInput) {
          titleInput.value = label;
        }
        titleInput.title = label;
        shell.setAttribute('aria-label', label);
        frame.title = label;
        const move = shell.querySelector<HTMLElement>('.host-window-move');
        move?.setAttribute(
          'aria-label',
          arrangement.mode() === 'stacked'
            ? `Move window ${data.windowId}: ${label} (Ctrl/⌘+Shift+Up/Down to resize height)`
            : `Move window ${data.windowId}: ${label} (arrow keys; Ctrl/⌘+Shift+arrows to resize)`,
        );
        shell.querySelector('.host-window-close')?.setAttribute('aria-label', `Close ${label}`);
      }
    }
    // Use Focus-aware persist so maximized geometry / focusWindowId stay correct.
    persist();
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

  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('resize', onResize);
  window.addEventListener('pagehide', onPersistDocumentIds);
  window.addEventListener('message', onActiveDraftMessage);
  window.addEventListener('typebridge-layout-mode', onLayoutModeEvent as EventListener);
  window.addEventListener('storage', onStorage);
  document.addEventListener('visibilitychange', onHostHidden);
  document.addEventListener('keydown', onHostCycleKey);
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
  if (bootActive) markActiveChrome(bootActive);
  if (focusId) api.setHostFocusMode(true, focusId);
  return api;
}
