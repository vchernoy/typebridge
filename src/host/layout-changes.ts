/**
 * Pure changes to the window list beyond the tilings in `layout.ts`: the windows a host starts
 * with, Focus filling the host and giving the old geometry back, and refitting after the host
 * changed size. Positions/sizes/document ids only — never document text.
 */
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  clampRect,
  defaultRectForIndex,
  isFullscreenRect,
  stackPhoneWindows,
  type HostWindowLayout,
  type ViewportSize,
} from './layout';
import type { EffectiveLayoutMode } from './layout-mode';

/** The first window of a host without a saved layout. */
export function primaryWindow(view: ViewportSize, documentId?: string): HostWindowLayout {
  const primary: HostWindowLayout = {
    id: 'main',
    ...(documentId ? { documentId } : {}),
    ...defaultRectForIndex(0, view),
    z: 1,
  };
  // First window fills the host for single-window parity with step 3.
  primary.x = 0;
  primary.y = 0;
  primary.w = view.width;
  primary.h = view.height;
  return primary;
}

/** Saved windows, fitted to the host they are restored in. */
export function restoredWindows(
  saved: HostWindowLayout[],
  view: ViewportSize,
  mode: EffectiveLayoutMode,
): HostWindowLayout[] {
  return saved.map((win, index) => ({
    ...win,
    // Stacked heights may exceed the viewport (scrollable list); only clamp in free mode.
    ...(mode === 'stacked'
      ? { x: 0, w: Math.max(MIN_WINDOW_WIDTH, view.width), h: Math.max(MIN_WINDOW_HEIGHT, win.h) }
      : clampRect(win, view)),
    z: win.z || index + 1,
  }));
}

/** The frontmost window. */
export function topmostWindow(windows: HostWindowLayout[]): HostWindowLayout | undefined {
  return windows.reduce<HostWindowLayout | undefined>(
    (best, win) => (!best || win.z > best.z ? win : best),
    undefined,
  );
}

/** One window fills the host; the others stay as they are. */
export function fillHost(windows: HostWindowLayout[], id: string, view: ViewportSize): HostWindowLayout[] {
  return windows.map(win => (
    win.id === id
      ? { ...win, x: 0, y: 0, w: view.width, h: view.height }
      : win
  ));
}

/** Give each window the geometry and z-order it has in `prior`; windows missing there stay as they are. */
export function restoreGeometry(windows: HostWindowLayout[], prior: HostWindowLayout[]): HostWindowLayout[] {
  const byId = new Map(prior.map(win => [win.id, win]));
  return windows.map(win => {
    const before = byId.get(win.id);
    return before ? { ...win, x: before.x, y: before.y, w: before.w, h: before.h, z: before.z } : win;
  });
}

/**
 * One window fills the host and keeps its z-order; the others go back to the geometry they have
 * in `prior`, so earlier F6 cycles in Focus do not leave them at full size.
 */
export function maximizeWindow(
  windows: HostWindowLayout[],
  id: string,
  view: ViewportSize,
  prior: HostWindowLayout[] = [],
): HostWindowLayout[] {
  const others = restoreGeometry(windows, prior);
  return fillHost(windows, id, view).map((win, index) => (win.id === id ? win : others[index]));
}

/** Stacked layout: one window gets a new height and the ones below it move. */
export function withStackedHeight(
  windows: HostWindowLayout[],
  id: string,
  height: number,
  view: ViewportSize,
): HostWindowLayout[] {
  const index = windows.findIndex(win => win.id === id);
  if (index < 0) return windows;
  const heights = windows.map(win => win.h);
  heights[index] = Math.max(MIN_WINDOW_HEIGHT, height);
  return stackPhoneWindows(windows, view, heights);
}

/** Free layout: keep every window inside the host. `before` is the host's size until now, if it changed. */
export function refitWindows(
  windows: HostWindowLayout[],
  view: ViewportSize,
  before?: ViewportSize,
): HostWindowLayout[] {
  return windows.map(win => (
    // A full-bleed window grows with the host too (clamping alone only shrinks it, so a
    // taller host left a gap and the next drag moved it instead of restoring it).
    before && isFullscreenRect(win, before)
      ? { ...win, x: 0, y: 0, w: view.width, h: view.height }
      : { ...win, ...clampRect(win, view) }
  ));
}
