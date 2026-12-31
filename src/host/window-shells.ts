/** The shells of the host windows on the page, by window id, in the order the windows were opened. */
import type { HostWindowLayout } from './layout';
import type { WindowShell } from './window-shell';

export type WindowShells = {
  /** Put a new window's shell on the page. */
  add: (id: string, shell: WindowShell) => void;
  get: (id: string) => WindowShell | undefined;
  /** Window ids in opening order (stable, unlike the layout list, which activation re-sorts). */
  ids: () => string[];
  /** Every shell on the page, also of a window that is closing. */
  entries: () => Iterable<[string, WindowShell]>;
  /** Move the shells to where the layouts say. */
  place: (windows: readonly HostWindowLayout[]) => void;
  /** Take a window's shell, with its iframe, off the page. */
  remove: (id: string) => void;
  clear: () => void;
};

export function createWindowShells(root: HTMLElement): WindowShells {
  const shells = new Map<string, WindowShell>();
  return {
    add: (id, shell) => {
      root.append(shell.element);
      shells.set(id, shell);
    },
    get: id => shells.get(id),
    ids: () => [...shells.keys()],
    entries: () => shells.entries(),
    place: windows => {
      for (const win of windows) shells.get(win.id)?.place(win);
    },
    remove: id => {
      shells.get(id)?.element.remove();
      shells.delete(id);
    },
    clear: () => {
      for (const shell of shells.values()) shell.element.remove();
      shells.clear();
    },
  };
}
