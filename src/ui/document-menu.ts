/**
 * Document menu (#123, step 3 / #175 step 8): the ▾ button next to the document title
 * opens a panel with search, the document list and New, Import, Export and Delete.
 * Escape, a click outside or an action closes it; Escape and actions return focus to ▾.
 * Opening a document from the list (click, or Enter/Space on the highlighted row)
 * closes it; arrow keys in the list only move the highlight (#459).
 */
import type { DocumentList } from './document-list';
import { registerEscapeLayer } from './escape-layers';

export function setupDocumentMenu(list: DocumentList, deps?: {
  /** Re-render the list when the search query changes (#175 step 8). */
  onSearch?: (query: string) => void;
  /** Reload the list from storage when the menu opens (documents made in other windows). */
  onOpen?: () => void;
}): void {
  const panel = document.querySelector<HTMLElement>('#doc-menu')!;
  const button = document.querySelector<HTMLButtonElement>('#doc-menu-open')!;
  const search = document.querySelector<HTMLInputElement>('#doc-search');
  const fit = (): void => {
    if (panel.hidden) return;
    panel.style.maxHeight = `${Math.max(44, innerHeight - panel.getBoundingClientRect().top - 12)}px`;
    panel.style.overflowY = 'auto';
  };
  function open(): void {
    panel.hidden = false;
    fit();
    button.setAttribute('aria-expanded', 'true');
    deps?.onOpen?.();
    if (search) {
      search.value = '';
      deps?.onSearch?.('');
      list.highlightSelected();
      search.focus();
    } else {
      list.highlightSelected();
      list.focus();
    }
  }
  function close(returnFocus: boolean): void {
    if (panel.hidden) return;
    panel.hidden = true;
    const tools = panel.querySelector<HTMLElement>('#more-menu');
    if (tools) tools.hidden = true;
    panel.querySelector('#more-open')?.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-expanded', 'false');
    if (search) {
      search.value = '';
      deps?.onSearch?.('');
    }
    if (returnFocus) button.focus();
  }
  button.addEventListener('click', () => { if (panel.hidden) open(); else close(true); });
  window.addEventListener('resize', fit);
  // Format/view/privacy chrome can wrap without a viewport resize.
  new ResizeObserver(fit).observe(button.closest('.doc')!);
  registerEscapeLayer(panel, 20, () => close(true));
  document.addEventListener('pointerdown', event => {
    const target = event.target as Node | null;
    if (!panel.hidden && target && !panel.contains(target) && !button.contains(target)) close(false);
  });
  // An action hides the panel holding the focused button, so give focus back to ▾;
  // an action that opens a document may then move it to the editor itself.
  const bound = new WeakSet<HTMLButtonElement>();
  for (const action of panel.querySelectorAll<HTMLButtonElement>('.doc-actions button')) {
    bound.add(action);
    action.addEventListener('click', () => close(true));
  }
  // Actions added later (Save to account, #435) close the panel too, before their own handlers.
  panel.querySelector('.doc-actions')?.addEventListener('click', event => {
    const action = (event.target as Element | null)?.closest<HTMLButtonElement>('.doc-actions button');
    if (action && !bound.has(action)) close(true);
  }, true);
  list.element.addEventListener('change', () => {
    // Close after every other change listener has read the picked value: close()
    // clears the search, and the re-render resets the list to the current document.
    // A keyboard pick gives focus back to ▾ (the opener may then move it to the editor).
    const keyboard = list.pickSource === 'keyboard';
    setTimeout(() => { close(keyboard); }, 0);
  });
  search?.addEventListener('input', () => {
    deps?.onSearch?.(search.value);
    // A query highlights its best (first) match; ↓ or Enter then lands on it.
    if (search.value.trim()) list.activateFirst();
  });
  search?.addEventListener('keydown', event => {
    if ((event.key === 'ArrowDown' || event.key === 'Enter') && !list.disabled) {
      event.preventDefault();
      list.focus();
    }
  });
}
