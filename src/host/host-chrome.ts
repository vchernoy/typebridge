/**
 * Shows the arrangement's state on the host page (#175 step 6): layout mode and Focus classes,
 * which window is active or hidden, the toolbar's buttons, the two-line Focus title bar, and
 * Focus in the embedded editors. It reads the state and never changes it.
 */
import { editorWindowApi } from '../view/embed-api';
import type { EffectiveLayoutMode } from './layout-mode';
import type { WindowArrangement } from './window-arrangement';
import type { WindowShells } from './window-shells';

export type HostChromeDeps = {
  root: HTMLElement;
  toolbar: HTMLElement;
  arrangement: Pick<WindowArrangement, 'activeId' | 'hostFocus' | 'isFull' | 'mode'>;
  shells: Pick<WindowShells, 'entries' | 'get'>;
};

export type HostChrome = {
  /** Show the layout mode and host Focus everywhere: page, windows and toolbar. */
  showMode: () => void;
  /** The page already shows this layout mode. */
  showsMode: (mode: EffectiveLayoutMode) => boolean;
  /** Mark the active window, without raising it. */
  markActive: () => void;
  syncToolbar: () => void;
  /** Turn Focus on in the active window's editor (when `enabled`) and off in the others. */
  syncEmbeddedFocus: (enabled: boolean) => void;
  /** Put the brand, mode switch and Settings back in the toolbar, before their title bar goes away. */
  returnFocusChrome: () => void;
};

export function createHostChrome(deps: HostChromeDeps): HostChrome {
  const { root, toolbar, arrangement, shells } = deps;

  const syncToolbar = (): void => {
    const addBtn = toolbar.querySelector<HTMLButtonElement>('[data-host-action="new-window"]');
    // Closing windows still occupy slots until commit finishes (#254 optional P3).
    if (addBtn) addBtn.disabled = arrangement.isFull() || arrangement.hostFocus();
    for (const action of ['tile-side', 'tile-stack'] as const) {
      const btn = toolbar.querySelector<HTMLButtonElement>(`[data-host-action="${action}"]`);
      if (btn) btn.hidden = arrangement.mode() === 'stacked' || arrangement.hostFocus();
    }
  };

  /**
   * Host Focus is two lines (#175 follow-up): the focused window's title bar carries the
   * brand, its title and ✎, the shared Latin/Кириллица switch and ⚙ Settings, and the host
   * toolbar hides. The nodes move (ids, listeners and state stay); they return on exit,
   * which is a call without a title bar.
   */
  const placeFocusChrome = (titleBar?: HTMLElement): void => {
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
    if (brand && brand.parentElement !== toolbar) toolbar.prepend(brand);
    if (modeSwitch && settings && settings.parentElement !== toolbar) toolbar.append(modeSwitch, settings);
  };

  return {
    showMode: () => {
      const mode = arrangement.mode();
      const hostFocus = arrangement.hostFocus();
      const activeId = arrangement.activeId();
      root.dataset.layoutMode = mode;
      document.body.classList.toggle('host-stacked', mode === 'stacked');
      document.body.classList.toggle('host-focus-mode', hostFocus);
      for (const [id, shell] of shells.entries()) shell.showMode({ hostFocus, active: id === activeId });
      placeFocusChrome(hostFocus ? shells.get(activeId)?.titleBar : undefined);
      syncToolbar();
    },
    showsMode: mode => root.dataset.layoutMode === mode,
    markActive: () => {
      const activeId = arrangement.activeId();
      for (const [id, shell] of shells.entries()) shell.markActive(id === activeId);
    },
    syncToolbar,
    syncEmbeddedFocus: enabled => {
      for (const [id, { frame }] of shells.entries()) {
        try {
          const hooks = editorWindowApi(frame.contentWindow);
          const want = enabled && id === arrangement.activeId();
          const doc = frame.contentDocument;
          const already = !!doc?.body.classList.contains('focus-mode');
          if (want === already) continue;
          // Only the focused window shows Exit focus; others stay Normal.
          hooks?.__typebridgeSetFocusMode?.(want);
        } catch { /* Unexpected cross-origin. */ }
      }
    },
    returnFocusChrome: () => { placeFocusChrome(); },
  };
}
