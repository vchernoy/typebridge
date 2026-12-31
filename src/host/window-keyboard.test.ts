import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createWindowArrangement, type WindowArrangement } from './window-arrangement';
import { handleMoveKey, rectAfterKey } from './window-keyboard';

const rect = { x: 100, y: 100, w: 400, h: 300 };
const view = { width: 1000, height: 700 };

it('rectAfterKey moves or resizes for arrows only', () => {
  expect(rectAfterKey('ArrowLeft', rect, 16, false)).toEqual({ ...rect, x: 84 });
  expect(rectAfterKey('ArrowDown', rect, 16, true)).toEqual({ ...rect, h: 316 });
  expect(rectAfterKey('Enter', rect, 16, false)).toBeUndefined();
});

describe('handleMoveKey', () => {
  let arrangement: WindowArrangement;
  let save: ReturnType<typeof vi.fn<() => void>>;
  const press = (key: string, modifiers: Partial<KeyboardEvent> = {}) => {
    const preventDefault = vi.fn();
    const event = { key, shiftKey: false, ctrlKey: false, metaKey: false, preventDefault, ...modifiers } as unknown as KeyboardEvent;
    handleMoveKey('main', event, {
      viewport: () => view,
      arrangement,
      actions: { activate: arrangement.setActive, place: arrangement.place, setStackedHeight: arrangement.setStackedHeight },
      save,
    });
    return preventDefault.mock.calls.length > 0;
  };

  beforeEach(() => {
    save = vi.fn<() => void>();
    arrangement = createWindowArrangement(() => view);
    arrangement.start([{ id: 'main', z: 1, ...rect }]);
  });

  it('moves by 16 px, 64 px with Shift, and resizes with Ctrl/⌘+Shift', () => {
    expect(press('ArrowRight')).toBe(true);
    press('ArrowDown', { shiftKey: true });
    press('ArrowLeft', { metaKey: true, shiftKey: true });
    expect(arrangement.find('main')).toMatchObject({ x: 116, y: 164, w: 384, h: 300 });
    expect(save).toHaveBeenCalledTimes(3);
  });

  it('restores a full-bleed window before moving it, but not before resizing it', () => {
    arrangement.place('main', { x: 0, y: 0, w: 1000, h: 700 });
    press('ArrowUp', { ctrlKey: true, shiftKey: true });
    expect(arrangement.find('main')).toMatchObject({ w: 1000, h: 684 });
    arrangement.place('main', { x: 0, y: 0, w: 1000, h: 700 });
    press('ArrowRight');
    expect(arrangement.find('main')).toMatchObject({ x: 32, y: 16, w: 640, h: 480 });
  });

  it('changes only the height in the stacked layout', () => {
    arrangement.changeMode('stacked');
    expect(press('ArrowDown')).toBe(false);
    expect(press('ArrowRight', { ctrlKey: true, shiftKey: true })).toBe(false);
    expect(press('ArrowDown', { ctrlKey: true, shiftKey: true })).toBe(true);
    expect(arrangement.find('main')).toMatchObject({ x: 0, w: 1000, h: 316 });
  });

  it('leaves other keys, and every key in Focus, alone', () => {
    expect(press('Enter')).toBe(false);
    arrangement.enterFocus('main');
    expect(press('ArrowRight')).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});
