/**
 * Which host window shows which document: the ids and titles open now, finding the exact live
 * editor of a document (#330), and showing a saved document in a window (#39).
 */
import { editorWindowApi } from '../view/embed-api';
import type { HostWindowLayout } from './layout';
import type { WindowActions } from './window-actions';
import type { WindowArrangement } from './window-arrangement';
import type { WindowShells } from './window-shells';

export type WindowDocumentsDeps = {
  arrangement: Pick<WindowArrangement, 'has' | 'hostFocus' | 'setDocument' | 'windows'>;
  shells: Pick<WindowShells, 'get'>;
  actions: Pick<WindowActions, 'activate' | 'setHostFocus' | 'show'>;
  /** The document a window's editor reports now; undefined when it cannot be asked. */
  probeDocumentId: (windowId: string) => string | undefined;
  /** Load a document in a window's iframe. */
  load: (windowId: string, documentId: string) => void;
  addWindow: (documentId: string) => string | undefined;
  save: () => void;
  /** No window can be handed over now: the host is going away, or a confirm modal is open. */
  unavailable: () => boolean;
  /** The window is closing. */
  closing: (windowId: string) => boolean;
};

export type WindowDocuments = {
  openDocumentIds: (exceptWindowId?: string) => string[];
  openTitles: (exceptWindowId?: string) => string[];
  hasExistingEditor: (windowId: string, documentId: string, source: Window) => boolean;
  activateExistingEditor: (windowId: string, documentId: string, source: Window) => boolean;
  openDocument: (documentId: string) => 'shown' | 'opened' | 'full';
};

export function createWindowDocuments(deps: WindowDocumentsDeps): WindowDocuments {
  const { arrangement, shells, actions } = deps;

  const hasExistingEditor = (windowId: string, documentId: string, source: Window): boolean => {
    if (!documentId || deps.closing(windowId) || deps.unavailable()) return false;
    const shell = shells.get(windowId);
    if (!arrangement.has(windowId) || !shell?.frame.isConnected || !shell.element.isConnected
        || shell.frame.contentWindow !== source) return false;
    try {
      // Deliberately no layout/sessionStorage fallback: those can name an old
      // document while the iframe is loading, switching or unavailable.
      return editorWindowApi(shell.frame.contentWindow)?.__typebridgeStoredDocumentId?.() === documentId;
    } catch { return false; }
  };

  /** The title on a window's title bar, or the editor's own while that is empty. */
  const titleOf = (windowId: string): string | undefined => {
    const shell = shells.get(windowId);
    const hooks = editorWindowApi(shell?.frame.contentWindow);
    if (hooks?.__typebridgeStoredDocumentId?.() === '') return undefined;
    const fromChrome = shell?.titleField.title.value.trim();
    if (fromChrome) return fromChrome;
    try {
      return hooks?.__typebridgeGetTitle?.()?.trim();
    } catch { return undefined; /* Mid-navigation. */ }
  };

  const openWindows = (exceptWindowId?: string): HostWindowLayout[] => (
    arrangement.windows().filter(win => !(exceptWindowId && win.id === exceptWindowId))
  );

  return {
    openDocumentIds: exceptWindowId => {
      const ids: string[] = [];
      for (const win of openWindows(exceptWindowId)) {
        if (win.documentId) ids.push(win.documentId);
      }
      return ids;
    },
    openTitles: exceptWindowId => {
      const titles: string[] = [];
      for (const win of openWindows(exceptWindowId)) {
        const title = titleOf(win.id);
        if (title) titles.push(title);
      }
      return titles;
    },
    hasExistingEditor,
    activateExistingEditor: (windowId, documentId, source) => {
      if (!hasExistingEditor(windowId, documentId, source)) return false;
      actions.show(windowId);
      return true;
    },
    openDocument: documentId => {
      // The window's current document (it may have switched since the layout was saved).
      const shownIn = (win: HostWindowLayout): string | undefined => deps.probeDocumentId(win.id) ?? win.documentId;
      // A restored Focus would refuse a new window although fewer than the cap are open, and
      // its one maximized window cannot be closed (#246 review): show the copy outside Focus.
      if (arrangement.hostFocus()) actions.setHostFocus(false);
      const existing = arrangement.windows().find(win => shownIn(win) === documentId);
      if (existing) { actions.activate(existing.id); return 'shown'; }
      // The primary window, still starting without a document (a first visit: no saved layout or
      // remembered document), opens the newest saved one, which is this copy (view/boot.ts;
      // other windows open a fresh document). Load the copy there instead of opening it twice
      // (#246 review).
      const unassigned = arrangement.windows().find(win => win.id === 'main' && shownIn(win) === undefined);
      if (unassigned) {
        arrangement.setDocument(unassigned.id, documentId);
        deps.load(unassigned.id, documentId);
        actions.activate(unassigned.id);
        deps.save();
        return 'shown';
      }
      return deps.addWindow(documentId) ? 'opened' : 'full';
    },
  };
}
