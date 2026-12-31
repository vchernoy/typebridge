/**
 * Closing a host window (#175 step 5, #254): ask its editor, reserve the window while the editor
 * finishes, then take it off the page and forget its session keys. The last window never closes,
 * and one close runs per window.
 */
import type { HostChrome } from './host-chrome';
import type { LayoutPersistence } from './layout-persistence';
import type { WindowActions } from './window-actions';
import type { WindowArrangement } from './window-arrangement';
import type { WindowShells } from './window-shells';

/** The editor's side of a close (see `WindowManagerDeps`). */
export type CloseHooks = {
  /** Ask the iframe whether it is safe to close (unsaved/private prompts). */
  prepareClose: (frame: HTMLIFrameElement) => Promise<boolean>;
  /** After prepareClose succeeds, arm discard/unload suppression before removing the iframe. */
  commitClose?: (frame: HTMLIFrameElement) => void | Promise<void>;
  /** prepareClose succeeded but this close will not commit (e.g. last-window race); thaw the editor. */
  cancelClose?: (frame: HTMLIFrameElement) => void;
};

export type WindowCloseDeps = {
  hooks: CloseHooks;
  arrangement: Pick<
    WindowArrangement,
    | 'activeId' | 'cancelClosing' | 'finishClosing' | 'has' | 'hostFocus' | 'isClosing' | 'leaveFocus' | 'mode'
    | 'setActive' | 'stack' | 'startClosing' | 'topmost' | 'windows'
  >;
  shells: Pick<WindowShells, 'get' | 'place' | 'remove'>;
  chrome: Pick<HostChrome, 'returnFocusChrome' | 'showMode' | 'syncEmbeddedFocus' | 'syncToolbar'>;
  actions: Pick<WindowActions, 'markActive'>;
  persistence: Pick<LayoutPersistence, 'save'>;
};

export type WindowClose = {
  /** Close a window; false when it stays open. */
  close: (id: string) => Promise<boolean>;
  /** The window is preparing or finishing a close. */
  inProgress: (id: string) => boolean;
};

/** Remove a closed window's scoped session keys: its draft hint, pending backup and writing positions. */
export function forgetWindowSession(id: string, storage: Storage): void {
  const marker = `::w:${id}`;
  const writingMarker = `w:${id}.`;
  const remove: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key) continue;
    if (key.includes(marker) || key.includes(writingMarker)) remove.push(key);
  }
  for (const key of remove) storage.removeItem(key);
  storage.removeItem(`typebridge.pendingDraft.v1${marker}`);
}

/** The iframe's document is still loading, so its editor cannot answer yet. */
function stillLoading(frame: HTMLIFrameElement): boolean {
  try {
    return !!frame.contentDocument && frame.contentDocument.readyState !== 'complete';
  } catch { return false; /* Cross-origin unexpectedly — fall through to prepareClose. */ }
}

export function createWindowClose(deps: WindowCloseDeps): WindowClose {
  const { hooks, arrangement, shells, chrome, actions, persistence } = deps;
  /** Close already preparing or committing — ignore duplicate close clicks (#254 Codex P1). */
  const closeInFlight = new Set<string>();

  const inProgress = (id: string): boolean => arrangement.isClosing(id) || closeInFlight.has(id);

  /** Another window stays open, and this one has not closed meanwhile. */
  const mayClose = (id: string): boolean => arrangement.windows().length > 1 && arrangement.has(id);

  /** Take the window off the page. In Focus, the toolbar's nodes leave its title bar first. */
  const removeShell = (id: string): void => {
    const isFocused = (): boolean => arrangement.hostFocus() && arrangement.activeId() === id;
    if (isFocused()) chrome.returnFocusChrome();
    shells.remove(id);
    arrangement.finishClosing(id);
    if (isFocused()) {
      // Closing the Focus window exits Focus — restore remaining windows first so
      // earlier F6 maximize cycles do not leave full-viewport leftovers (Codex P1).
      arrangement.leaveFocus();
      chrome.syncEmbeddedFocus(false);
    }
  };

  const activateNext = (id: string): void => {
    if (arrangement.activeId() !== id) return;
    // Prefer the frontmost remaining window (not the first in the list) so free-layout
    // stacking and the next F6 origin stay aligned with what the user sees.
    const topmost = arrangement.topmost();
    if (topmost) actions.markActive(topmost.id);
    else arrangement.setActive('main');
  };

  const finish = (id: string): void => {
    removeShell(id);
    activateNext(id);
    // Drop scoped session keys after the iframe is gone. prepareClose only returns
    // true for a clean close or an explicit discard, so pendingDraft is safe to
    // remove here — and doing it *after* unload beats a pagehide that recreates it.
    try {
      forgetWindowSession(id, sessionStorage);
    } catch { /* Blocked sessionStorage — layout still closes. */ }
    if (arrangement.mode() === 'stacked' && !arrangement.hostFocus()) arrangement.stack();
    shells.place(arrangement.windows());
    chrome.showMode();
    persistence.save();
  };

  return {
    inProgress,
    close: async id => {
      if (arrangement.windows().length <= 1) return false;
      // Coalesce duplicate close clicks: a second prepare must not cancelClose the first's
      // in-flight commit and thaw the editor while removal is still committed (#254 Codex P1).
      if (inProgress(id)) return false;
      closeInFlight.add(id);
      try {
        const frame = shells.get(id)?.frame;
        if (frame) {
          if (stillLoading(frame)) return false;
          const ok = await hooks.prepareClose(frame);
          if (!ok) return false;
          // Another close may have finished while we awaited consent — never drop the last window.
          if (!mayClose(id)) {
            // prepareClose may have left editors frozen for discard; thaw the surviving window (#254).
            hooks.cancelClose?.(frame);
            return false;
          }
          // Reserve before awaiting commit: commitClose is async (discard cleanup), and without a
          // reservation two closes of the final pair can both pass the check above then both remove
          // their iframes, leaving zero windows (#254 Codex P1). The id stays reserved so
          // a new window cannot reuse it while the shell still holds the closing iframe (#254).
          const reserved = arrangement.startClosing(id);
          chrome.syncToolbar();
          try {
            await hooks.commitClose?.(frame);
          } catch (error) {
            arrangement.cancelClosing(reserved);
            chrome.syncToolbar();
            hooks.cancelClose?.(frame);
            throw error;
          }
        } else if (!mayClose(id)) {
          return false;
        } else {
          arrangement.startClosing(id);
          chrome.syncToolbar();
        }
        finish(id);
        return true;
      } finally {
        closeInFlight.delete(id);
      }
    },
  };
}
