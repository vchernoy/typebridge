import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, type HostWindowLayout } from './layout';
import { createWindowArrangement } from './window-arrangement';
import { createWindowDrag, resizedRect, resizeEdges } from './window-drag';

const view = { width: 1000, height: 700 };
const start = { x: 200, y: 100, w: 400, h: 300 };

describe('resizeEdges', () => {
  it('names the edges of a handle in the free layout', () => {
    expect(resizeEdges('nw', 'free')).toEqual({ left: true, right: false, top: true, bottom: false });
    expect(resizeEdges('e', 'free')).toEqual({ left: false, right: true, top: false, bottom: false });
  });

  it('allows only the height grip in the stacked layout', () => {
    expect(resizeEdges('se', 'stacked')).toEqual({ bottom: true });
    expect(resizeEdges('n', 'stacked')).toBeUndefined();
  });
});

describe('resizedRect', () => {
  it('keeps the opposite edge in place at the minimum size', () => {
    const rect = resizedRect(start, { left: true, top: true }, 900, 900, view);
    expect(rect).toEqual({ x: 600 - MIN_WINDOW_WIDTH, y: 400 - MIN_WINDOW_HEIGHT, w: MIN_WINDOW_WIDTH, h: MIN_WINDOW_HEIGHT });
  });

  it('stops at the host\'s edge without moving the window', () => {
    expect(resizedRect(start, { right: true, bottom: true }, 900, 900, view)).toEqual({ x: 200, y: 100, w: 800, h: 600 });
  });
});

describe('dragging', () => {
  let host: EventTarget;
  let handle: EventTarget & HTMLElement;
  let corner: EventTarget & HTMLElement;
  let saves: number;
  const element = (dataset = {}) => Object.assign(new EventTarget(), { dataset, setPointerCapture: vi.fn() }) as unknown as EventTarget & HTMLElement;
  const pointer = (target: EventTarget, type: string, clientX = 0, clientY = 0) => {
    target.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { clientX, clientY, pointerId: 1 }));
  };

  function harness(rect: Partial<HostWindowLayout> = {}) {
    const arrangement = createWindowArrangement(() => view);
    arrangement.start([{ id: 'main', z: 1, ...start, ...rect }]);
    const { place, setStackedHeight, fit } = arrangement;
    const drag = createWindowDrag({
      root: { getBoundingClientRect: () => ({ left: 0, top: 50 }) } as HTMLElement,
      viewport: () => view,
      arrangement,
      actions: { activate: arrangement.setActive, place, setStackedHeight, fit },
      save: () => { saves++; },
    });
    drag.attach('main', { moveHandle: handle, resizeHandles: [corner] });
    const rectNow = () => {
      const { x, y, w, h } = arrangement.find('main')!;
      return { x, y, w, h };
    };
    return { arrangement, drag, rectNow };
  }

  beforeEach(() => {
    host = new EventTarget();
    vi.stubGlobal('window', host);
    handle = element(); corner = element({ resize: 'se' });
    saves = 0;
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('moves with the pointer and saves once, when dropped', () => {
    const { rectNow } = harness();
    pointer(handle, 'pointerdown', 300, 110);
    pointer(host, 'pointermove', 350, 140);
    pointer(host, 'pointermove', 360, 160);
    expect(rectNow()).toEqual({ ...start, x: 260, y: 150 });
    expect(saves).toBe(0);
    pointer(host, 'pointerup');
    expect(saves).toBe(1);
    pointer(host, 'pointermove', 500, 500);
    expect(rectNow()).toEqual({ ...start, x: 260, y: 150 });
  });

  it('snaps to a quarter when dropped at a corner', () => {
    const { rectNow } = harness();
    pointer(handle, 'pointerdown', 300, 110);
    pointer(host, 'pointermove', 110, 20);
    pointer(host, 'pointerup');
    expect(rectNow()).toEqual({ x: 0, y: 0, w: 500, h: 350 });
  });

  it('a click neither restores a full-bleed window nor saves', () => {
    const full = { x: 0, y: 0, w: 1000, h: 700 };
    const { rectNow } = harness(full);
    pointer(handle, 'pointerdown', 300, 10);
    pointer(host, 'pointermove', 302, 11);
    pointer(host, 'pointerup');
    expect(rectNow()).toEqual(full);
    expect(saves).toBe(0);
  });

  it('restores a full-bleed window under the pointer, then drags it from there', () => {
    const { rectNow } = harness({ x: 0, y: 0, w: 1000, h: 700 });
    pointer(handle, 'pointerdown', 300, 10);
    pointer(host, 'pointermove', 500, 400);
    // The pointer is at (500, 350) in the host, whose box starts at y = 50.
    expect(rectNow()).toEqual({ x: 180, y: 110, w: 640, h: 480 });
    pointer(host, 'pointermove', 490, 410);
    expect(rectNow()).toEqual({ x: 170, y: 120, w: 640, h: 480 });
  });

  it('changes only the height in the stacked layout, and does not move there', () => {
    const { arrangement, rectNow } = harness({ x: 0, y: 0, w: 1000 });
    arrangement.changeMode('stacked');
    pointer(handle, 'pointerdown', 300, 10);
    pointer(host, 'pointermove', 400, 200);
    expect(rectNow().x).toBe(0);
    pointer(corner, 'pointerdown', 300, 300);
    pointer(host, 'pointermove', 900, 380);
    pointer(host, 'pointerup');
    expect(rectNow()).toEqual({ x: 0, y: 0, w: 1000, h: 380 });
    expect(saves).toBe(1);
  });

  it('does not start in Focus, and stops after dispose', () => {
    const { arrangement, drag, rectNow } = harness();
    arrangement.enterFocus('main');
    pointer(handle, 'pointerdown', 300, 110);
    pointer(host, 'pointermove', 400, 200);
    arrangement.leaveFocus();
    pointer(corner, 'pointerdown', 600, 400);
    drag.dispose();
    pointer(host, 'pointermove', 650, 450);
    expect(rectNow()).toEqual(start);
  });
});
