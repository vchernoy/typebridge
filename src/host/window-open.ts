/**
 * Opening a host window (#175 step 5): build its shell, load its editor, and connect its title
 * bar, resize handles and iframe to what they do. Also the windows the host starts with.
 */
import type { HostChrome } from './host-chrome';
import type { HostWindowLayout } from './layout';
import type { WindowActions } from './window-actions';
import type { WindowArrangement } from './window-arrangement';
import type { WindowClose } from './window-close';
import type { WindowCycle } from './window-cycle';
import type { WindowDrag } from './window-drag';
import { connectWindowFrame } from './window-frame';
import { handleMoveKey, type WindowKeyboardDeps } from './window-keyboard';
import { createWindowShell } from './window-shell';
import type { WindowShells } from './window-shells';

export type WindowOpenDeps = {
  /** Build the iframe src for a window id. */
  editorSrc: (windowId: string, documentId?: string) => string;
  viewport: WindowKeyboardDeps['viewport'];
  arrangement: Pick<
    WindowArrangement,
    'activeId' | 'find' | 'hostFocus' | 'isFull' | 'mode' | 'open' | 'stack' | 'start' | 'windows'
  >;
  shells: Pick<WindowShells, 'add' | 'place'>;
  chrome: Pick<HostChrome, 'showMode' | 'syncToolbar'>;
  actions: Pick<WindowActions, 'activate' | 'place' | 'setStackedHeight'>;
  drag: Pick<WindowDrag, 'attach'>;
  cycle: WindowCycle['cycle'];
  close: WindowClose['close'];
  save: () => void;
};

export type WindowOpen = {
  /** Put the host's first windows on the page. */
  start: (initial: HostWindowLayout[]) => void;
  /** Open a window (showing a document) in front; undefined when no more fit or in host Focus. */
  add: (documentId?: string) => string | undefined;
};

export function createWindowOpen(deps: WindowOpenDeps): WindowOpen {
  const { viewport, arrangement, shells, chrome, actions, drag, cycle, close, save } = deps;

  const mount = (win: HostWindowLayout): void => {
    const { id } = win;
    const activate = (): void => { actions.activate(id); };
    const shell = createWindowShell(id, {
      mode: arrangement.mode,
      activate,
      cycleFocus: backward => { cycle(id, backward); },
    });
    shells.add(id, shell);
    shell.place(win);
    shell.element.addEventListener('pointerdown', activate);
    shell.titleField.applyChromeTitle(shell.titleField.title.value);
    connectWindowFrame({
      frame: shell.frame,
      titleField: shell.titleField,
      src: deps.editorSrc(id, win.documentId),
      hostFocus: arrangement.hostFocus,
      isActive: () => arrangement.activeId() === id,
      activate,
      cycleFocus: backward => { cycle(undefined, backward); },
    });
    drag.attach(id, shell);
    shell.moveHandle.addEventListener('keydown', event => {
      handleMoveKey(id, event, { viewport, arrangement, actions, save });
    });
    shell.closeBtn.addEventListener('click', () => { void close(id); });
  };

  return {
    start: initial => {
      arrangement.start(initial);
      for (const win of initial) mount(win);
      chrome.syncToolbar();
    },
    add: documentId => {
      if (arrangement.hostFocus() || arrangement.isFull()) return undefined;
      const win = arrangement.open(documentId);
      mount(win);
      if (arrangement.mode() === 'stacked') {
        arrangement.stack();
        shells.place(arrangement.windows());
      }
      actions.activate(win.id);
      chrome.showMode();
      save();
      return win.id;
    },
  };
}
