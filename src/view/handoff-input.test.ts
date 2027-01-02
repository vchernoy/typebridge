import { describe, expect, it, vi } from 'vitest';
import type { BufferedInsert } from './handoff';
import { listenForHandoffInput } from './handoff-input';

function setup(state: { pending?: boolean; mayStart?: boolean } = {}) {
  const field = new EventTarget();
  const actions = {
    pending: () => state.pending ?? false,
    mayStart: () => state.mayStart ?? true,
    start: vi.fn<(held?: BufferedInsert[]) => void>(),
    hold: vi.fn<(insert: BufferedInsert) => void>(),
    noteSelection: vi.fn(),
  };
  const stop = listenForHandoffInput(field as HTMLTextAreaElement, actions);
  /** Returns whether the field was kept from handling the event itself. */
  const send = (type: string, properties: object = {}): boolean =>
    !field.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), properties));
  return { actions, send, stop };
}
const paste = (text: string) => ({ clipboardData: { getData: () => text } });
const inputs = [
  ['a key', 'keydown', { key: 'a' }, { kind: 'type', text: 'a' }],
  ['Backspace from a virtual keyboard', 'beforeinput', { inputType: 'deleteContentBackward' }, { kind: 'delete', direction: 'backward' }],
  ['a paste', 'paste', paste('clip'), { kind: 'paste', text: 'clip' }],
] as const;

describe('in a read-only field', () => {
  it('a pointer starts a request, and the click that follows notes the caret', () => {
    const state = { pending: false };
    const { actions, send } = setup(state);
    send('click');
    expect(actions.noteSelection).not.toHaveBeenCalled();
    expect(send('pointerdown')).toBe(false);
    expect(actions.start).toHaveBeenCalledExactlyOnceWith();
    state.pending = true;
    send('click');
    expect(actions.noteSelection).toHaveBeenCalledOnce();
  });

  it.each(inputs)('%s starts a request with that input', (_name, type, properties, insert) => {
    const { actions, send } = setup();
    expect(send(type, properties)).toBe(true);
    expect(actions.start).toHaveBeenCalledExactlyOnceWith([insert]);
    expect(actions.hold).not.toHaveBeenCalled();
  });

  it('focus, Tab, shortcuts and an empty paste do not', () => {
    const { actions, send } = setup();
    const taken = [
      send('focus'), send('keydown', { key: 'Tab' }), send('keydown', { key: 'c', ctrlKey: true }),
      send('keydown', { key: 'ArrowLeft' }), send('beforeinput', { inputType: 'historyUndo', data: null }),
      send('paste', paste('')), send('paste', { clipboardData: null }),
    ];
    expect(taken).not.toContain(true);
    expect(actions.start).not.toHaveBeenCalled();
  });
});

describe('during a request', () => {
  it.each(inputs)('%s is held', (_name, type, properties, insert) => {
    const { actions, send } = setup({ pending: true });
    expect(send(type, properties)).toBe(true);
    expect(actions.hold).toHaveBeenCalledExactlyOnceWith(insert);
    expect(actions.start).not.toHaveBeenCalled();
  });

  it('input that cannot be held is stopped, but Tab still leaves the field', () => {
    const { actions, send } = setup({ pending: true });
    expect(send('beforeinput', { inputType: 'historyUndo', data: null })).toBe(true);
    expect(send('keydown', { key: 'Tab' })).toBe(false);
    expect(actions.hold).not.toHaveBeenCalled();
  });
});

it('leaves an editable field alone', () => {
  const { actions, send } = setup({ mayStart: false });
  send('pointerdown');
  expect(inputs.map(([, type, properties]) => send(type, properties))).toEqual([false, false, false]);
  expect(actions.start).not.toHaveBeenCalled();
});

it('stops listening', () => {
  const { actions, send, stop } = setup();
  stop();
  send('pointerdown');
  for (const [, type, properties] of inputs) expect(send(type, properties)).toBe(false);
  expect(actions.start).not.toHaveBeenCalled();
});
