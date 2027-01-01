/**
 * Dragging host windows with the pointer: the ☰ handle moves a window (a full-bleed one restores
 * first, and it snaps when dropped near an edge), the edges and corners resize it, and in the
 * stacked layout the bottom grip changes its height. Owns the drag in progress.
 */
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  MOVE_RESTORE_THRESHOLD_PX,
  clampRect,
  clampResizeRect,
  isFullscreenRect,
  restoreForMove,
  snapRect,
  type HostWindowLayout,
  type ViewportSize,
  type WindowRect,
} from './layout';
import type { EffectiveLayoutMode } from './layout-mode';
import type { WindowActions } from './window-actions';
import type { WindowArrangement } from './window-arrangement';
import type { WindowShell } from './window-shell';

export type ResizeEdges = { left?: boolean; right?: boolean; top?: boolean; bottom?: boolean };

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
    edges: ResizeEdges;
    originX: number;
    originY: number;
    start: WindowRect;
  };

/** The edges a `data-resize` handle moves, or undefined when it does nothing in this mode. */
export function resizeEdges(edge: string, mode: EffectiveLayoutMode): ResizeEdges | undefined {
  // Phone stack: height grip only (south / south-east / south-west).
  if (mode === 'stacked') return edge.includes('s') ? { bottom: true } : undefined;
  return {
    left: edge.includes('w'),
    right: edge.includes('e'),
    top: edge.includes('n'),
    bottom: edge.includes('s'),
  };
}

/** `start` with the dragged edges moved by the pointer's distance, inside the host. */
export function resizedRect(
  start: WindowRect,
  edges: ResizeEdges,
  dx: number,
  dy: number,
  view: ViewportSize,
): WindowRect {
  let { x, y, w, h } = start;
  if (edges.left) {
    const nextX = start.x + dx;
    const maxX = start.x + start.w - MIN_WINDOW_WIDTH;
    x = Math.min(nextX, maxX);
    w = start.w + (start.x - x);
  }
  if (edges.right) w = start.w + dx;
  if (edges.top) {
    const nextY = start.y + dy;
    const maxY = start.y + start.h - MIN_WINDOW_HEIGHT;
    y = Math.min(nextY, maxY);
    h = start.h + (start.y - y);
  }
  if (edges.bottom) h = start.h + dy;
  return clampResizeRect({ x, y, w, h }, view, edges, start);
}

export type WindowDragDeps = {
  /** The host's box, for its size and for pointer positions in it. */
  root: HTMLElement;
  viewport: () => ViewportSize;
  arrangement: Pick<WindowArrangement, 'find' | 'hostFocus' | 'mode'>;
  actions: Pick<WindowActions, 'activate' | 'fit' | 'place' | 'setStackedHeight'>;
  save: () => void;
};

export type WindowDrag = {
  /** Let the pointer drag this window by its move handle and resize handles. */
  attach: (id: string, shell: Pick<WindowShell, 'moveHandle' | 'resizeHandles'>) => void;
  /** Stop following the pointer. */
  dispose: () => void;
};

const rectOf = (win: HostWindowLayout): WindowRect => ({ x: win.x, y: win.y, w: win.w, h: win.h });

export function createWindowDrag(deps: WindowDragDeps): WindowDrag {
  const { root, viewport, arrangement, actions, save } = deps;
  let drag: DragKind | undefined;

  const startMove = (id: string, moveHandle: HTMLElement, event: PointerEvent): void => {
    event.preventDefault();
    actions.activate(id);
    if (arrangement.mode() === 'stacked' || arrangement.hostFocus()) return;
    const current = arrangement.find(id);
    if (!current) return;
    const view = viewport();
    drag = {
      type: 'move',
      id,
      originX: event.clientX,
      originY: event.clientY,
      start: rectOf(current),
      restoreOnDrag: isFullscreenRect(current, view),
      didMove: false,
    };
    moveHandle.setPointerCapture(event.pointerId);
  };

  const startResize = (id: string, handle: HTMLElement, event: PointerEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    actions.activate(id);
    if (arrangement.hostFocus()) return;
    const current = arrangement.find(id);
    if (!current) return;
    const edges = resizeEdges(handle.dataset.resize ?? '', arrangement.mode());
    if (!edges) return;
    drag = {
      type: 'resize',
      id,
      edges,
      originX: event.clientX,
      originY: event.clientY,
      start: rectOf(current),
    };
    handle.setPointerCapture(event.pointerId);
  };

  const moveTo = (move: Extract<DragKind, { type: 'move' }>, event: PointerEvent): void => {
    const dx = event.clientX - move.originX;
    const dy = event.clientY - move.originY;
    const view = viewport();
    const distance = Math.hypot(dx, dy);
    if (distance < MOVE_RESTORE_THRESHOLD_PX && !move.didMove) return;
    move.didMove = true;
    if (move.restoreOnDrag) {
      const rootBox = root.getBoundingClientRect();
      move.start = restoreForMove(move.start, view, {
        x: event.clientX - rootBox.left,
        y: event.clientY - rootBox.top,
      });
      move.originX = event.clientX;
      move.originY = event.clientY;
      move.restoreOnDrag = false;
      actions.place(move.id, move.start);
      return;
    }
    actions.place(move.id, clampRect({
      x: move.start.x + dx,
      y: move.start.y + dy,
      w: move.start.w,
      h: move.start.h,
    }, view));
  };

  const resizeTo = (resize: Extract<DragKind, { type: 'resize' }>, event: PointerEvent): void => {
    const dx = event.clientX - resize.originX;
    const dy = event.clientY - resize.originY;
    if (arrangement.mode() === 'stacked' && resize.edges.bottom) {
      actions.setStackedHeight(resize.id, resize.start.h + dy);
      return;
    }
    actions.place(resize.id, resizedRect(resize.start, resize.edges, dx, dy, viewport()));
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!drag) return;
    if (drag.type === 'move') moveTo(drag, event);
    else resizeTo(drag, event);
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
      actions.place(id, snapRect(current, viewport()));
      save();
      return;
    }
    if (wasResize) {
      if (arrangement.mode() === 'stacked') actions.fit();
      save();
    }
  };

  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);

  return {
    attach: (id, { moveHandle, resizeHandles }) => {
      moveHandle.addEventListener('pointerdown', event => { startMove(id, moveHandle, event); });
      for (const handle of resizeHandles) {
        handle.addEventListener('pointerdown', event => { startResize(id, handle, event); });
      }
    },
    dispose: () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    },
  };
}
