/**
 * Moving and resizing a host window from the keyboard, on its ☰ handle: arrows move it (Shift
 * for longer steps), Ctrl/⌘+Shift+arrows resize it. In the stacked layout only its height changes.
 */
import {
  KEYBOARD_MOVE_STEP_PX,
  clampRect,
  restoreForMove,
  type ViewportSize,
  type WindowRect,
} from './layout';
import type { WindowActions } from './window-actions';
import type { WindowArrangement } from './window-arrangement';

/** `base` moved (or resized) by one arrow key press; undefined for any other key. */
export function rectAfterKey(key: string, base: WindowRect, step: number, resize: boolean): WindowRect | undefined {
  if (key === 'ArrowLeft') {
    return resize
      ? { ...base, w: base.w - step }
      : { ...base, x: base.x - step };
  }
  if (key === 'ArrowRight') {
    return resize
      ? { ...base, w: base.w + step }
      : { ...base, x: base.x + step };
  }
  if (key === 'ArrowUp') {
    return resize
      ? { ...base, h: base.h - step }
      : { ...base, y: base.y - step };
  }
  if (key === 'ArrowDown') {
    return resize
      ? { ...base, h: base.h + step }
      : { ...base, y: base.y + step };
  }
  return undefined;
}

export type WindowKeyboardDeps = {
  viewport: () => ViewportSize;
  arrangement: Pick<WindowArrangement, 'find' | 'hostFocus' | 'mode'>;
  actions: Pick<WindowActions, 'activate' | 'place' | 'setStackedHeight'>;
  save: () => void;
};

/** A keydown on the move handle of window `id`. */
export function handleMoveKey(id: string, event: KeyboardEvent, deps: WindowKeyboardDeps): void {
  const { viewport, arrangement, actions, save } = deps;
  if (arrangement.hostFocus()) return;
  const current = arrangement.find(id);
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
    actions.activate(id);
    actions.setStackedHeight(id, current.h + (event.key === 'ArrowDown' ? step : -step));
    save();
    return;
  }
  // Restore full-bleed only for real moves — resize keeps the current size.
  const base = resize ? current : restoreForMove(current, view);
  const next = rectAfterKey(event.key, base, step, resize);
  if (!next) return;
  event.preventDefault();
  actions.activate(id);
  actions.place(id, clampRect(next, view));
  save();
}
