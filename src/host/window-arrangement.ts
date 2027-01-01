/**
 * The host windows' arrangement (#175 step 5–6): where each window is and which document it
 * shows, which one is active, the layout mode, and host Focus with the arrangement it goes back
 * to. This is the one owner of that state. It has no DOM and saves nothing: callers ask for a
 * change, then show it (window-shells.ts, host-chrome.ts) and save it (layout-persistence.ts).
 */
import {
  MAX_HOST_WINDOWS,
  bringToFront,
  defaultRectForIndex,
  mintWindowId,
  stackPhoneWindows,
  tileSideBySide,
  tileStacked,
  type HostLayoutState,
  type HostWindowLayout,
  type ViewportSize,
  type WindowRect,
} from './layout';
import { fillHost, maximizeWindow, refitWindows, restoreGeometry, topmostWindow, withStackedHeight } from './layout-changes';
import type { EffectiveLayoutMode } from './layout-mode';

export type WindowArrangement = {
  /** The open windows. Free-layout activation re-sorts them by z. Read only. */
  windows: () => readonly HostWindowLayout[];
  find: (id: string) => HostWindowLayout | undefined;
  has: (id: string) => boolean;
  topmost: () => HostWindowLayout | undefined;
  activeId: () => string;
  mode: () => EffectiveLayoutMode;
  hostFocus: () => boolean;

  /** Begin with these windows. */
  start: (initial: HostWindowLayout[]) => void;
  /** Add a window in front, at the next default place. */
  open: (documentId?: string) => HostWindowLayout;
  /** No room for another window; closing windows keep their slots until they are gone. */
  isFull: () => boolean;

  /**
   * Closing takes the window out of the list but reserves its id and slot, because its shell and
   * iframe stay until the editor has finished (#254).
   */
  startClosing: (id: string) => HostWindowLayout;
  /** The close failed: put the window back. */
  cancelClosing: (reserved: HostWindowLayout) => void;
  /** The window is gone: free its id and slot, also in the arrangement Focus goes back to. */
  finishClosing: (id: string) => void;
  isClosing: (id: string) => boolean;

  setActive: (id: string) => void;
  /** Free layout outside Focus: put the window in front of the others. */
  raise: (id: string) => void;
  place: (id: string, rect: WindowRect) => void;
  /** Stacked layout: give one window a new height. */
  setStackedHeight: (id: string, height: number) => void;

  /** Switch the layout mode; true when that moved the windows now shown. */
  changeMode: (next: EffectiveLayoutMode) => boolean;
  tileSideBySide: () => void;
  tileStacked: () => void;
  stack: () => void;
  /** Keep every window inside the host in the current mode. */
  fit: () => void;
  /** The host changed size: fit the windows to it; one that filled the old size fills the new one. */
  fitToNewSize: () => void;
  /** Take the current host size as the one to compare the next `fitToNewSize` with. */
  rememberSize: () => void;

  /** Enter Focus (on this window, if it is open) and remember the arrangement to go back to. */
  enterFocus: (id?: string) => void;
  /** Focus: the active window fills the host. */
  fillWithActive: () => void;
  /**
   * Maximize the active window to the host viewport without rewriting the remembered
   * arrangement. Non-active windows go back to it so a later Focus exit/close
   * does not reveal stale full-viewport geometry left by earlier F6 cycles.
   */
  maximizeActive: () => void;
  /** Leave Focus and go back to the remembered arrangement. */
  leaveFocus: () => void;
  /** Leave Focus without moving any window (the host is going away). */
  dropFocus: () => void;

  /** This window now shows this document. */
  setDocument: (id: string, documentId: string) => void;
  /** A document was erased: no window shows it any more. Returns the windows that did. */
  forgetDocument: (documentId: string) => string[];
  /**
   * Updates the windows' document ids to those `documentOf` reports now, and returns the state to
   * save. While Focus maximizes a window, this is the pre-Focus geometry, so reload can restore
   * the prior free/stacked arrangement (and which window was focused).
   */
  record: (documentOf: (win: HostWindowLayout) => string | undefined) => HostLayoutState;
};

export function createWindowArrangement(viewport: () => ViewportSize): WindowArrangement {
  let layouts: HostWindowLayout[] = [];
  /** Window ids reserved between last-window check and finished commitClose (async discard). */
  const closingIds = new Set<string>();
  let mode: EffectiveLayoutMode = 'free';
  let hostFocus = false;
  let preFocusLayouts: HostWindowLayout[] | undefined;
  /** Host size at the last resize pass: a window that filled it keeps filling the new size. */
  let lastView: ViewportSize | undefined;
  let activeId = 'main';

  const find = (id: string): HostWindowLayout | undefined => layouts.find(win => win.id === id);
  const restack = (): void => {
    layouts = stackPhoneWindows(layouts, viewport(), layouts.map(win => win.h));
  };
  const fillWithActive = (): void => { layouts = fillHost(layouts, activeId, viewport()); };

  return {
    windows: () => layouts,
    find,
    has: id => layouts.some(win => win.id === id),
    topmost: () => topmostWindow(layouts),
    activeId: () => activeId,
    mode: () => mode,
    hostFocus: () => hostFocus,

    start: initial => { layouts = initial; },
    open: documentId => {
      const view = viewport();
      const id = mintWindowId([...layouts.map(w => w.id), ...closingIds]);
      const maxZ = layouts.reduce((m, win) => Math.max(m, win.z), 0);
      const win: HostWindowLayout = {
        id,
        ...defaultRectForIndex(layouts.length, view),
        z: maxZ + 1,
        ...(documentId ? { documentId } : {}),
      };
      layouts = [...layouts, win];
      return win;
    },
    isFull: () => layouts.length + closingIds.size >= MAX_HOST_WINDOWS,

    startClosing: id => {
      const reserved = find(id)!;
      layouts = layouts.filter(win => win.id !== id);
      closingIds.add(id);
      return reserved;
    },
    cancelClosing: reserved => {
      layouts = [...layouts, reserved];
      closingIds.delete(reserved.id);
    },
    finishClosing: id => {
      closingIds.delete(id);
      if (preFocusLayouts) {
        preFocusLayouts = preFocusLayouts.filter(win => win.id !== id);
      }
    },
    isClosing: id => closingIds.has(id),

    setActive: id => { activeId = id; },
    raise: id => {
      if (mode === 'free' && !hostFocus) layouts = bringToFront(layouts, id);
    },
    place: (id, rect) => {
      layouts = layouts.map(win => (win.id === id ? { ...win, ...rect } : win));
    },
    setStackedHeight: (id, height) => { layouts = withStackedHeight(layouts, id, height, viewport()); },

    changeMode: next => {
      const previous = mode;
      mode = next;
      if (hostFocus) {
        // Mode can change under Focus (Auto + viewport). Keep the saved pre-Focus
        // geometry reachable for the mode that will apply on exit.
        const base = preFocusLayouts ?? layouts;
        if (mode === 'stacked' && previous !== 'stacked') {
          preFocusLayouts = stackPhoneWindows(base, viewport());
        } else if (mode === 'free' && previous === 'stacked') {
          preFocusLayouts = tileSideBySide(base, viewport());
        }
        return false;
      }
      if (mode === 'stacked' && previous !== 'stacked') {
        layouts = stackPhoneWindows(layouts, viewport());
        return true;
      }
      if (mode === 'free' && previous === 'stacked') {
        // Scrollable stack may place windows below the free-mode viewport — tile so all remain reachable.
        layouts = tileSideBySide(layouts, viewport());
        return true;
      }
      return false;
    },
    tileSideBySide: () => { layouts = tileSideBySide(layouts, viewport()); },
    tileStacked: () => { layouts = tileStacked(layouts, viewport()); },
    stack: () => { layouts = stackPhoneWindows(layouts, viewport()); },
    fit: () => {
      if (mode === 'stacked') restack();
      else layouts = refitWindows(layouts, viewport());
    },
    fitToNewSize: () => {
      if (hostFocus) {
        fillWithActive();
        return;
      }
      if (mode === 'stacked') {
        restack();
        return;
      }
      const view = viewport();
      const before = lastView;
      lastView = view;
      layouts = refitWindows(layouts, view, before);
    },
    rememberSize: () => { lastView = viewport(); },

    enterFocus: id => {
      if (id && layouts.some(win => win.id === id)) {
        activeId = id;
      }
      if (!preFocusLayouts) {
        preFocusLayouts = layouts.map(win => ({ ...win }));
      }
      hostFocus = true;
    },
    fillWithActive,
    maximizeActive: () => { layouts = maximizeWindow(layouts, activeId, viewport(), preFocusLayouts); },
    leaveFocus: () => {
      if (preFocusLayouts?.length) layouts = restoreGeometry(layouts, preFocusLayouts);
      hostFocus = false;
      preFocusLayouts = undefined;
    },
    dropFocus: () => { hostFocus = false; },

    setDocument: (id, documentId) => {
      const update = (win: HostWindowLayout): HostWindowLayout => (win.id === id ? { ...win, documentId } : win);
      layouts = layouts.map(update);
      if (preFocusLayouts) preFocusLayouts = preFocusLayouts.map(update);
    },
    forgetDocument: documentId => {
      const forget = (win: HostWindowLayout): HostWindowLayout => (
        win.documentId === documentId ? { ...win, documentId: undefined } : win
      );
      const shown = layouts.filter(win => win.documentId === documentId).map(win => win.id);
      layouts = layouts.map(forget);
      if (preFocusLayouts) preFocusLayouts = preFocusLayouts.map(forget);
      return shown;
    },
    record: documentOf => {
      const base = hostFocus && preFocusLayouts ? preFocusLayouts : layouts;
      const next = base.map(win => {
        const documentId = documentOf(win);
        return documentId ? { ...win, documentId } : { ...win, documentId: undefined };
      });
      if (hostFocus && preFocusLayouts) preFocusLayouts = next;
      else layouts = next;
      return {
        version: 1,
        windows: next,
        ...(hostFocus ? { focusWindowId: activeId } : {}),
      };
    },
  };
}
