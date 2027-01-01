import { beforeEach, describe, expect, it } from 'vitest';
import type { HostWindowLayout } from './layout';
import { createWindowArrangement, type WindowArrangement } from './window-arrangement';

let view = { width: 1000, height: 700 };
let arrangement: WindowArrangement;
const win = (id: string, rect: Partial<HostWindowLayout> = {}): HostWindowLayout => (
  { id, x: 10, y: 20, w: 400, h: 300, z: 1, ...rect }
);
const rect = (id: string) => {
  const { x, y, w, h } = arrangement.find(id)!;
  return [x, y, w, h];
};
const ids = () => arrangement.windows().map(w => w.id);
const record = () => arrangement.record(w => w.documentId);

beforeEach(() => {
  view = { width: 1000, height: 700 };
  arrangement = createWindowArrangement(() => view);
  arrangement.start([win('main', { z: 1 }), win('w2', { x: 500, z: 2 })]);
});

describe('opening and closing', () => {
  it('opens in front with a free id, up to the cap', () => {
    expect(arrangement.open('doc-3')).toMatchObject({ id: 'w3', z: 3, documentId: 'doc-3' });
    expect(arrangement.isFull()).toBe(false);
    arrangement.open();
    expect(arrangement.isFull()).toBe(true);
  });

  it('keeps the slot and id of a closing window until it is gone (#254)', () => {
    arrangement.open(); arrangement.open();
    arrangement.startClosing('w2');
    expect(ids()).toEqual(['main', 'w3', 'w4']);
    expect(arrangement.isClosing('w2')).toBe(true);
    expect(arrangement.isFull()).toBe(true);
    arrangement.finishClosing('w2');
    expect(arrangement.isFull()).toBe(false);
    expect(arrangement.open().id).toBe('w2');
  });

  it('does not reuse the id of a window that is still closing', () => {
    arrangement.startClosing('w2');
    expect(arrangement.open().id).toBe('w3');
  });

  it('puts the window back when its close failed', () => {
    const reserved = arrangement.startClosing('w2');
    arrangement.cancelClosing(reserved);
    expect(arrangement.has('w2')).toBe(true);
    expect(arrangement.isClosing('w2')).toBe(false);
  });
});

describe('z-order', () => {
  it('raises a window in the free layout only', () => {
    arrangement.raise('main');
    expect(arrangement.topmost()?.id).toBe('main');
    arrangement.changeMode('stacked');
    arrangement.raise('w2');
    expect(arrangement.topmost()?.id).toBe('main');
  });

  it('does not re-sort the windows in Focus', () => {
    arrangement.enterFocus('main');
    arrangement.raise('main');
    expect(arrangement.topmost()?.id).toBe('w2');
  });
});

describe('layout mode', () => {
  it('stacks, then tiles on the way back so no window stays below the host', () => {
    expect(arrangement.changeMode('free')).toBe(false);
    expect(arrangement.changeMode('stacked')).toBe(true);
    expect(rect('w2')).toEqual([0, 300, 1000, 300]);
    expect(arrangement.changeMode('free')).toBe(true);
    expect([rect('main'), rect('w2')]).toEqual([[0, 0, 500, 700], [500, 0, 500, 700]]);
  });

  it('in Focus changes only the arrangement to go back to', () => {
    arrangement.enterFocus('main');
    arrangement.fillWithActive();
    expect(arrangement.changeMode('stacked')).toBe(false);
    expect(rect('main')).toEqual([0, 0, 1000, 700]);
    arrangement.leaveFocus();
    expect(rect('w2')).toEqual([0, 300, 1000, 300]);
  });
});

describe('a new host size', () => {
  it('grows a window that filled the old size, compared with the last one seen', () => {
    arrangement.start([win('main', { x: 0, y: 0, w: 1000, h: 700 }), win('w2')]);
    arrangement.rememberSize();
    view = { width: 1200, height: 800 };
    arrangement.fitToNewSize();
    expect(rect('main')).toEqual([0, 0, 1200, 800]);
    expect(rect('w2')).toEqual([10, 20, 400, 300]);
    view = { width: 900, height: 600 };
    arrangement.fitToNewSize();
    expect(rect('main')).toEqual([0, 0, 900, 600]);
  });

  it('in Focus resizes only the active window', () => {
    arrangement.enterFocus('w2');
    arrangement.fitToNewSize();
    expect(rect('w2')).toEqual([0, 0, 1000, 700]);
    expect(rect('main')).toEqual([10, 20, 400, 300]);
  });
});

describe('Focus', () => {
  it('goes back to the arrangement from before the first Focus', () => {
    arrangement.enterFocus('main');
    arrangement.fillWithActive();
    arrangement.enterFocus('w2');
    arrangement.maximizeActive();
    expect([arrangement.activeId(), rect('main'), rect('w2')]).toEqual(['w2', [10, 20, 400, 300], [0, 0, 1000, 700]]);
    arrangement.leaveFocus();
    expect(arrangement.hostFocus()).toBe(false);
    expect([rect('main'), rect('w2')]).toEqual([[10, 20, 400, 300], [500, 20, 400, 300]]);
  });

  it('keeps the active window when asked for one that is not open', () => {
    arrangement.enterFocus('w9');
    expect(arrangement.activeId()).toBe('main');
    expect(arrangement.hostFocus()).toBe(true);
  });

  it('forgets a window closed in Focus', () => {
    arrangement.enterFocus('main');
    arrangement.startClosing('w2');
    arrangement.finishClosing('w2');
    expect(record().windows.map(w => w.id)).toEqual(['main']);
  });
});

describe('what is saved', () => {
  it('saves the windows as shown, with the document ids reported now', () => {
    const state = arrangement.record(w => (w.id === 'main' ? 'doc-new' : ''));
    expect(state).toEqual({ version: 1, windows: [win('main', { documentId: 'doc-new' }), { ...win('w2', { x: 500, z: 2 }), documentId: undefined }] });
    expect(arrangement.find('main')?.documentId).toBe('doc-new');
  });

  it('in Focus saves the geometry from before it, and which window has it', () => {
    arrangement.enterFocus('w2');
    arrangement.fillWithActive();
    expect(record()).toMatchObject({ focusWindowId: 'w2', windows: [{ id: 'main', w: 400 }, { id: 'w2', x: 500, w: 400 }] });
  });

  it('sets and forgets documents, also in the arrangement Focus goes back to', () => {
    arrangement.setDocument('main', 'doc-1');
    arrangement.enterFocus('main');
    arrangement.setDocument('w2', 'doc-1');
    expect(record().windows.map(w => w.documentId)).toEqual(['doc-1', 'doc-1']);
    expect(arrangement.forgetDocument('doc-1')).toEqual(['main', 'w2']);
    expect(record().windows.map(w => w.documentId)).toEqual([undefined, undefined]);
    arrangement.leaveFocus();
    expect(arrangement.windows().map(w => w.documentId)).toEqual([undefined, undefined]);
  });
});
