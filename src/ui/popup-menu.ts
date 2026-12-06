/**
 * A small button + `role="menu"` popup shared by the toolbar ⋯ Editing tools menu (#351, #459)
 * and Documents → Export… (#459). Enter, Space or ↓ on the button opens it and focuses the
 * first item (↑ the last); ↑/↓/Home/End move between items; Escape closes only this menu and
 * returns focus to its button; Tab, choosing an item or a click outside closes it.
 */
import { registerEscapeLayer } from './escape-layers';

export interface PopupMenu {
  open: (focus?: 'first' | 'last') => void;
  close: (returnFocus: boolean) => void;
}

export function setupPopupMenu(button: HTMLButtonElement, menu: HTMLElement, options: { place?: () => void } = {}): PopupMenu {
  const items = (): HTMLButtonElement[] => [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].filter(item => !item.disabled);
  function open(focus: 'first' | 'last' = 'first'): void {
    menu.hidden = false;
    options.place?.();
    button.setAttribute('aria-expanded', 'true');
    const list = items();
    (focus === 'first' ? list[0] : list[list.length - 1])?.focus();
  }
  function close(returnFocus: boolean): void {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (returnFocus) button.focus();
  }
  button.addEventListener('click', () => { if (menu.hidden) open(); else close(true); });
  button.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    open(event.key === 'ArrowDown' ? 'first' : 'last');
  });
  registerEscapeLayer(menu, 21, () => close(true));
  menu.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented) return;
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number): void => { event.preventDefault(); list[(to + list.length) % list.length]?.focus(); };
    if (event.key === 'ArrowDown') move(index + 1);
    else if (event.key === 'ArrowUp') move(index < 0 ? list.length - 1 : index - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(list.length - 1);
    else if (event.key === 'Tab') close(false);
  });
  // Choosing an item closes the menu before the item's own handler. Focus goes back to the menu's
  // button first (when it is still shown), so an action that opens nothing, such as Clear text on
  // an empty document, never leaves focus on a hidden item; a handler can still move it elsewhere.
  // Inside Documents, the panel has already closed and returned focus to ▾ by then.
  menu.addEventListener('click', event => {
    if ((event.target as Element | null)?.closest('[role="menuitem"]')) close(button.getClientRects().length > 0);
  }, true);
  document.addEventListener('pointerdown', event => {
    const target = event.target as Node | null;
    if (!menu.hidden && target && !menu.contains(target) && !button.contains(target)) close(false);
  });
  return { open, close };
}
