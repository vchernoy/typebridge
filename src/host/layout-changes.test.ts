import { describe, expect, it } from 'vitest';
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, type HostWindowLayout } from './layout';
import {
  fillHost, maximizeWindow, primaryWindow, refitWindows, restoreGeometry, restoredWindows, topmostWindow, withStackedHeight,
} from './layout-changes';

const view = { width: 1000, height: 700 };
const win = (id: string, rect: Partial<HostWindowLayout> = {}): HostWindowLayout => (
  { id, x: 10, y: 20, w: 400, h: 300, z: 1, ...rect }
);

describe('the windows a host starts with', () => {
  it('fills the host with one window, showing a requested document', () => {
    expect(primaryWindow(view)).toEqual({ id: 'main', x: 0, y: 0, w: 1000, h: 700, z: 1 });
    expect(primaryWindow(view, 'doc-1').documentId).toBe('doc-1');
  });

  it('fits saved free windows into a smaller host and numbers a missing z-order', () => {
    const saved = [win('main', { x: 900, w: 5000, z: 0 }), win('w2', { z: 7, documentId: 'doc-2' })];
    expect(restoredWindows(saved, view, 'free')).toEqual([
      win('main', { x: 0, w: 1000, z: 1 }),
      win('w2', { z: 7, documentId: 'doc-2' }),
    ]);
  });

  it('keeps saved stacked heights taller than the host, since the stack scrolls', () => {
    const [tall, short] = restoredWindows([win('main', { x: 50, h: 5000 }), win('w2', { h: 10 })], view, 'stacked');
    expect(tall).toMatchObject({ x: 0, w: 1000, h: 5000 });
    expect(short.h).toBe(MIN_WINDOW_HEIGHT);
  });
});

it('finds the frontmost window, the first one on equal z-order', () => {
  expect(topmostWindow([])).toBeUndefined();
  expect(topmostWindow([win('a', { z: 2 }), win('b', { z: 3 }), win('c', { z: 3 })])?.id).toBe('b');
});

describe('Focus geometry', () => {
  const prior = [win('main', { x: 1, z: 2 }), win('w2', { x: 500, z: 1 })];

  it('gives the other windows their old geometry back while one fills the host', () => {
    const cycled = fillHost(fillHost(prior, 'main', view), 'w2', view);
    expect(cycled.every(w => w.w === view.width)).toBe(true);
    expect(maximizeWindow(cycled, 'w2', view, prior)).toEqual([prior[0], { ...prior[1], x: 0, y: 0, w: 1000, h: 700 }]);
  });

  it('keeps the maximized window\'s own z-order', () => {
    const raised = prior.map(w => ({ ...w, z: w.z + 5 }));
    expect(maximizeWindow(raised, 'w2', view, prior).map(w => w.z)).toEqual([2, 6]);
  });

  it('restores geometry but keeps the current document, and leaves unknown windows alone', () => {
    const now = [win('main', { w: 1000, documentId: 'new' }), win('w3', { w: 1000 })];
    expect(restoreGeometry(now, prior)).toEqual([{ ...prior[0], documentId: 'new' }, now[1]]);
  });
});

describe('withStackedHeight', () => {
  it('moves the windows below and never goes under the minimum height', () => {
    const stack = [win('a', { y: 0, h: 300 }), win('b', { y: 300, h: 250 })];
    expect(withStackedHeight(stack, 'a', 400, view).map(w => [w.y, w.h])).toEqual([[0, 400], [400, 250]]);
    expect(withStackedHeight(stack, 'b', -50, view).map(w => w.h)).toEqual([300, MIN_WINDOW_HEIGHT]);
  });

  it('changes nothing for a window that is gone', () => {
    const stack = [win('a')];
    expect(withStackedHeight(stack, 'b', 400, view)).toBe(stack);
  });
});

describe('refitWindows', () => {
  const bigger = { width: 1300, height: 900 };

  it('grows a window that filled the old size, and only that one', () => {
    const full = win('main', { x: 0, y: 0, w: 1000, h: 700 });
    expect(refitWindows([full, win('w2')], bigger, view)).toEqual([{ ...full, w: 1300, h: 900 }, win('w2')]);
    expect(refitWindows([full], bigger)).toEqual([full]);
  });

  it('pulls windows back inside a smaller host', () => {
    const [moved] = refitWindows([win('w2', { x: 900, w: 600 })], { width: 320, height: 700 }, view);
    expect(moved).toMatchObject({ x: 0, w: 320 });
    expect(moved.w).toBeGreaterThanOrEqual(MIN_WINDOW_WIDTH);
  });
});
