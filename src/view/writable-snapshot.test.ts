import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StoredDraft } from '../editor/indexeddb';
import { createEditorState } from './editor-state';
import { createWritableSnapshot } from './writable-snapshot';

let preference: string | null;
beforeEach(() => {
  preference = null;
  vi.stubGlobal('localStorage', { getItem: () => preference });
});
afterEach(() => { vi.unstubAllGlobals(); });

function setup() {
  const state = createEditorState();
  const live = { text: 'one', revision: 1 };
  const writable = createWritableSnapshot(state, {
    workspace: { contentRevision: () => live.revision },
    snapshot: (): StoredDraft => ({ ...state.active, text: live.text }),
  });
  const take = () => {
    const { frozen, frozenContentRevision } = writable.take();
    return [frozen.text, frozenContentRevision];
  };
  return { state, live, writable, take };
}

it('keeps the last text typed while writes were allowed, with its content revision', () => {
  const { live, writable, take } = setup();
  writable.note();
  Object.assign(live, { text: 'typed in private', revision: 2 });
  preference = 'off';
  writable.note();
  expect(take()).toEqual(['one', 1]);
  // It is used once; then the live text is all there is.
  expect(take()).toEqual(['typed in private', 2]);
});

it('records nothing for a private document, and forgets when asked', () => {
  const { state, live, writable, take } = setup();
  writable.note();
  writable.forget();
  state.active.private = true;
  writable.note();
  live.text = 'two';
  expect(take()).toEqual(['two', 1]);
});
