import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StatusLine } from '../ui/status-line';
import { createEditorState } from './editor-state';
import { createPrivacyControl } from './privacy-control';

let preference: string | null;
beforeEach(() => {
  preference = null;
  vi.stubGlobal('localStorage', { getItem: () => preference });
});
afterEach(() => { vi.unstubAllGlobals(); });

function setup(embedded = false) {
  const state = createEditorState();
  const autosave = { checked: true, focus: vi.fn() };
  const privateMarker = { hidden: true };
  const setSaveStatus = vi.fn();
  const control = createPrivacyControl(state, { setSaveStatus, riskText: () => 'at risk' } as unknown as StatusLine, {
    autosave: autosave as unknown as HTMLInputElement,
    privateMarker: privateMarker as HTMLElement,
    embedded,
  });
  return { state, autosave, privateMarker, setSaveStatus, control };
}

it('shows a document as private for its own flag or for Private session', () => {
  const { state, autosave, privateMarker, control } = setup();
  const shown = () => { control.mirrorFromDocument(); return [autosave.checked, privateMarker.hidden]; };
  expect(shown()).toEqual([true, true]);
  state.active.private = true;
  expect(shown()).toEqual([false, false]);
  state.active.private = false;
  preference = 'off';
  expect(shown()).toEqual([false, false]);
});

it('keeps a storage problem visible instead of an Autosave message', () => {
  const { state, setSaveStatus, control } = setup();
  control.announce('Autosave on');
  state.storageProblem = 'blocked';
  control.announce('Autosave on');
  expect(setSaveStatus.mock.calls).toEqual([['Autosave on'], ['at risk', 'failure']]);
});

it.each([[false, 1], [true, 0]])('takes focus back unless the editor is embedded: %s', (embedded, times) => {
  const { autosave, control } = setup(embedded);
  control.refocus();
  expect(autosave.focus).toHaveBeenCalledTimes(times);
});
