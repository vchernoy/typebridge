/**
 * Toolbar ⋯ Editing tools (#351; moved from Documents to the editing toolbar in #459): Go to
 * line, Clear text and Keyboard shortcuts. Keyboard and Escape behaviour come from the shared
 * popup menu; opening Documents closes it.
 */
import { setupPopupMenu } from './popup-menu';

export function setupMoreMenu(): void {
  const button = document.querySelector<HTMLButtonElement>('#more-open')!;
  const menu = document.querySelector<HTMLElement>('#more-menu')!;
  // Keep the menu on screen when the button sits near the left edge.
  function place(): void {
    menu.style.left = ''; menu.style.right = '';
    if (menu.getBoundingClientRect().left < 8) { menu.style.left = '0'; menu.style.right = 'auto'; }
  }
  const tools = setupPopupMenu(button, menu, { place });
  document.querySelector('#doc-menu-open')?.addEventListener('click', () => tools.close(false));
}
