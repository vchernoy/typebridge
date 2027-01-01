/**
 * What can be done to the windows' arrangement: activate, move, tile, switch layout mode, host
 * Focus, refit after a resize. Each action changes the arrangement, shows it on the page and
 * saves it, in that order. `place`, `setStackedHeight` and `fit` leave saving to the caller,
 * because a drag saves once, at its end.
 */
import type { HostChrome } from './host-chrome';
import type { WindowRect } from './layout';
import type { EffectiveLayoutMode } from './layout-mode';
import type { LayoutPersistence } from './layout-persistence';
import type { WindowArrangement } from './window-arrangement';
import type { WindowShells } from './window-shells';

export type WindowActionsDeps = {
  arrangement: WindowArrangement;
  shells: Pick<WindowShells, 'place'>;
  chrome: HostChrome;
  persistence: Pick<LayoutPersistence, 'save'>;
};

export type WindowActions = {
  /** Make a window the active one: mark it, bring it to the front and, in Focus, show it. */
  activate: (id: string) => void;
  /** Activate a window and, in Focus, let it fill the host. */
  show: (id: string) => void;
  /** Mark a window as active without raising z-order or persisting. */
  markActive: (id: string) => void;
  place: (id: string, rect: WindowRect) => void;
  setStackedHeight: (id: string, height: number) => void;
  fit: () => void;
  tileSideBySide: () => void;
  tileStacked: () => void;
  setMode: (next: EffectiveLayoutMode) => void;
  setHostFocus: (enabled: boolean, sourceWindowId?: string) => void;
  /** The host's box changed size. */
  fitToNewSize: () => void;
};

export function createWindowActions(deps: WindowActionsDeps): WindowActions {
  const { arrangement, shells, chrome, persistence } = deps;

  const showPlaces = (): void => { shells.place(arrangement.windows()); };

  const markActive = (id: string): void => {
    arrangement.setActive(id);
    chrome.markActive();
  };

  const activate = (id: string): void => {
    markActive(id);
    arrangement.raise(id);
    showPlaces();
    if (arrangement.hostFocus()) {
      chrome.showMode();
      chrome.syncEmbeddedFocus(true);
    }
    persistence.save();
  };

  const tile = (arrange: () => void): void => {
    if (arrangement.mode() === 'stacked' || arrangement.hostFocus()) return;
    arrange();
    showPlaces();
    persistence.save();
  };

  return {
    activate,
    show: id => {
      activate(id);
      // In host Focus, activation only swaps visibility — apply full-viewport geometry
      // so the newly active window matches setHostFocus(true) maximize behavior.
      if (arrangement.hostFocus()) {
        arrangement.maximizeActive();
        showPlaces();
      }
    },
    markActive,
    place: (id, rect) => {
      arrangement.place(id, rect);
      const win = arrangement.find(id);
      if (win) shells.place([win]);
    },
    setStackedHeight: (id, height) => {
      arrangement.setStackedHeight(id, height);
      showPlaces();
    },
    fit: () => {
      arrangement.fit();
      showPlaces();
    },
    tileSideBySide: () => { tile(arrangement.tileSideBySide); },
    tileStacked: () => { tile(arrangement.tileStacked); },
    setMode: next => {
      if (next === arrangement.mode() && chrome.showsMode(next)) {
        chrome.showMode();
        return;
      }
      if (arrangement.changeMode(next)) showPlaces();
      chrome.showMode();
      persistence.save();
    },
    setHostFocus: (enabled, sourceWindowId) => {
      if (enabled) {
        arrangement.enterFocus(sourceWindowId);
        // The host toolbar hides in Focus: measure the root after that.
        chrome.showMode();
        arrangement.fillWithActive();
      } else {
        if (!arrangement.hostFocus()) return;
        arrangement.leaveFocus();
        arrangement.fit();
      }
      showPlaces();
      chrome.showMode();
      chrome.syncEmbeddedFocus(enabled);
      persistence.save();
    },
    fitToNewSize: () => {
      arrangement.fitToNewSize();
      showPlaces();
      persistence.save();
    },
  };
}
