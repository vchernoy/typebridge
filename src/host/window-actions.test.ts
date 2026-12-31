import { beforeEach, expect, it } from 'vitest';
import { createWindowActions, type WindowActions } from './window-actions';
import { createWindowArrangement, type WindowArrangement } from './window-arrangement';

let view: { width: number; height: number };
let calls: string[];
let shownMode: string | undefined;
let arrangement: WindowArrangement;
let actions: WindowActions;

beforeEach(() => {
  view = { width: 1000, height: 700 };
  calls = [];
  shownMode = undefined;
  arrangement = createWindowArrangement(() => view);
  arrangement.start([{ id: 'main', x: 10, y: 20, w: 400, h: 300, z: 1 }, { id: 'w2', x: 500, y: 20, w: 400, h: 300, z: 2 }]);
  actions = createWindowActions({
    arrangement,
    shells: { place: windows => { calls.push(`place ${windows.map(win => win.id)}`); } },
    chrome: {
      showMode: () => {
        calls.push('mode');
        shownMode = arrangement.mode();
        // The host toolbar hides in Focus, so the windows get its room.
        view = { width: 1000, height: arrangement.hostFocus() ? 740 : 700 };
      },
      showsMode: mode => shownMode === mode,
      markActive: () => { calls.push(`active ${arrangement.activeId()}`); },
      syncToolbar: () => undefined,
      syncEmbeddedFocus: on => { calls.push(`editors ${on}`); },
      returnFocusChrome: () => undefined,
    },
    persistence: { save: () => { calls.push('save'); } },
  });
});

it('activate raises the window and saves', () => {
  actions.activate('main');
  expect(calls).toEqual(['active main', 'place w2,main', 'save']);
});

it('Focus fills the host as measured after its toolbar hid, and gives the old arrangement back', () => {
  actions.setHostFocus(true, 'main');
  expect(calls).toEqual(['mode', 'place main,w2', 'mode', 'editors true', 'save']);
  expect(arrangement.find('main')).toMatchObject({ x: 0, y: 0, w: 1000, h: 740 });
  actions.show('w2');
  expect(arrangement.find('w2')).toMatchObject({ x: 0, w: 1000, h: 740 });
  expect(arrangement.find('main')).toMatchObject({ x: 10, w: 400 });
  actions.setHostFocus(false);
  expect(arrangement.find('w2')).toMatchObject({ x: 500, w: 400 });
  calls = [];
  actions.setHostFocus(false);
  expect(calls).toEqual([]);
});

it('setMode saves only when the page did not show that mode yet', () => {
  actions.setMode('free');
  expect(calls).toEqual(['mode', 'save']);
  actions.setMode('free');
  expect(calls).toEqual(['mode', 'save', 'mode']);
  actions.setMode('stacked');
  expect(calls.slice(3)).toEqual(['place main,w2', 'mode', 'save']);
});

it('does not tile in the stacked layout or in Focus', () => {
  actions.setMode('stacked');
  calls = [];
  actions.tileSideBySide();
  actions.setMode('free');
  actions.setHostFocus(true);
  calls = [];
  actions.tileStacked();
  expect(calls).toEqual([]);
});
