/**
 * F6 / Shift+F6 (#175 step 11): move to the next or previous host window and focus it. The host
 * page, the title fields and the editor iframes each see their own key events, so all of them
 * use `isCycleKey` and call here.
 */
import type { WindowActions } from './window-actions';
import type { WindowArrangement } from './window-arrangement';
import type { WindowShells } from './window-shells';

/** F6 alone or with Shift, pressed once and not handled yet. */
export function isCycleKey(event: KeyboardEvent): boolean {
  if (event.key !== 'F6' || event.altKey || event.ctrlKey || event.metaKey) return false;
  return !event.isComposing && !event.repeat && !event.defaultPrevented;
}

/** The window after (or before) `origin`, going round; the first one when `origin` is not listed. */
export function nextWindowId(order: string[], origin: string, backward: boolean): string {
  const index = order.indexOf(origin);
  const step = backward ? -1 : 1;
  return order[(index < 0 ? 0 : index + step + order.length) % order.length]!;
}

/** True when a confirm modal is open on the host or any embedded window. */
export function confirmModalOpen(shells: Pick<WindowShells, 'entries'>): boolean {
  if (document.querySelector('.confirm-backdrop, [aria-modal="true"]')) return true;
  for (const [, { frame }] of shells.entries()) {
    try {
      if (frame.contentDocument?.querySelector('.confirm-backdrop, [aria-modal="true"]')) {
        return true;
      }
    } catch { /* Mid-navigation. */ }
  }
  return false;
}

export type WindowCycleDeps = {
  arrangement: Pick<WindowArrangement, 'activeId' | 'has' | 'windows'>;
  shells: Pick<WindowShells, 'entries' | 'get' | 'ids'>;
  actions: Pick<WindowActions, 'show'>;
};

export type WindowCycle = {
  /**
   * Cycle to the next host window (DOM/layout order). Raises z-order in free mode.
   * `fromId` is the cycle origin when focus is in a window that is not yet active
   * (host title pointerdown stops shell activation).
   */
  cycle: (fromId?: string, backward?: boolean) => void;
  /** Host-chrome F6 (iframe keydowns are handled per frame in window-frame.ts). */
  onHostKey: (event: KeyboardEvent) => void;
};

export function createWindowCycle(deps: WindowCycleDeps): WindowCycle {
  const { arrangement, shells, actions } = deps;

  /** Focus the editor field, falling back to the host title when the iframe is mid-boot. */
  const focusWindowSurface = (id: string): void => {
    const shell = shells.get(id);
    try {
      const editor = shell?.frame.contentDocument?.querySelector<HTMLElement>('#editor');
      if (editor && !(editor as HTMLTextAreaElement).disabled) {
        editor.focus();
        return;
      }
    } catch { /* Mid-navigation — fall through to title. */ }
    shell?.titleField.title.focus();
  };

  const cycle = (fromId?: string, backward = false): void => {
    if (arrangement.windows().length === 0) return;
    // Keep modal focus traps intact (discard / Edit here / private reload).
    if (confirmModalOpen(shells)) return;
    // Cycle in the stable order windows were opened (shell order), not the layout list, which
    // free-layout activation re-sorts by z — that made F6/Shift+F6 jump unpredictably.
    const order = shells.ids().filter(id => arrangement.has(id));
    if (order.length === 0) return;
    const origin = (fromId && order.includes(fromId)) ? fromId : arrangement.activeId();
    const nextId = nextWindowId(order, origin, backward);
    actions.show(nextId);
    // After Focus maximize swaps the visible shell, focus on the next frame.
    window.requestAnimationFrame(() => { focusWindowSurface(nextId); });
  };

  return {
    cycle,
    onHostKey: event => {
      if (!isCycleKey(event)) return;
      event.preventDefault();
      // Move/close controls activate only on pointer — Tab into them leaves the active id stale.
      const focused = document.activeElement;
      const shell = focused instanceof Element ? focused.closest('.host-window') : null;
      const fromId = shell instanceof HTMLElement ? shell.dataset.windowId : undefined;
      cycle(fromId, event.shiftKey);
    },
  };
}
