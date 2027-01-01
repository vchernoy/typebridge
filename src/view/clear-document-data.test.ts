import { beforeEach, expect, it, vi } from 'vitest';
import { askConfirmChoice } from '../ui/confirm-dialog';
import { createClearDocumentData } from './clear-document-data';
import { createEditorState } from './editor-state';
import type { PrivacyControl } from './privacy-control';
import type { SaveResult } from './saver';

vi.mock('../ui/confirm-dialog', () => ({ askConfirmChoice: vi.fn() }));

let answer: (clear: boolean) => void;
beforeEach(() => {
  vi.mocked(askConfirmChoice).mockReset().mockReturnValue(new Promise(resolve => { answer = resolve; }));
});

function setup(deleted = true, inFlight?: Promise<SaveResult>) {
  const state = createEditorState();
  state.active = { id: 'doc', title: 'T', text: 'kept', updatedAt: 1, revision: 2 };
  const release = vi.fn(async () => undefined);
  state.ownership = { release } as never;
  const offerDeleteSavedCopy = vi.fn(async () => {
    if (deleted) state.active = { ...state.active, revision: 0 };
    return { skipAutosaveOff: false };
  });
  const finish = vi.fn();
  const setDocumentId = vi.fn();
  const { clearSavedData } = createClearDocumentData(state, {
    autosave: {} as HTMLElement,
    workspace: { bumpSessionGeneration: () => 1, setDocumentId },
    controlBlocked: () => false,
    saver: { cancel: () => undefined, inFlight: () => inFlight },
    renderDrafts: () => undefined,
    control: { lock: () => undefined, setChecked: () => undefined, syncPrivateMarker: () => undefined } as unknown as PrivacyControl,
    transition: { active: () => false, begin: () => undefined },
    savedCopy: { offerDeleteSavedCopy },
    finish,
  });
  return { state, release, offerDeleteSavedCopy, finish, setDocumentId, clearSavedData };
}

it('keeps the text as a new private document that owns nothing of the erased one', async () => {
  const { state, release, setDocumentId, finish, clearSavedData } = setup();
  const clearing = clearSavedData();
  answer(true);
  await clearing;
  expect(state.active).toMatchObject({ text: 'kept', private: true, revision: 0 });
  expect(state.active.id).not.toBe('doc');
  expect(setDocumentId).toHaveBeenCalledWith(state.active.id);
  expect(state.ownership).toBeUndefined();
  expect(release).toHaveBeenCalledOnce();
  expect(finish).toHaveBeenCalledWith(false);
});

it('keeps the document and its ownership when the saved copy could not be deleted', async () => {
  const { state, release, clearSavedData } = setup(false);
  const clearing = clearSavedData();
  answer(true);
  await clearing;
  expect(state.active).toMatchObject({ id: 'doc', private: true, revision: 2 });
  expect(release).not.toHaveBeenCalled();
});

it('touches nothing when another document is shown by the time the question is answered', async () => {
  const { state, offerDeleteSavedCopy, finish, clearSavedData } = setup();
  const clearing = clearSavedData();
  state.active = { ...state.active, id: 'other' };
  answer(true);
  await clearing;
  expect(state.active.private).toBeUndefined();
  expect(offerDeleteSavedCopy).not.toHaveBeenCalled();
  expect(finish).toHaveBeenCalledWith(false);
});

it('deletes nothing when the save in flight moved the text to a conflict copy', async () => {
  let settle!: (result: SaveResult) => void;
  const { state, offerDeleteSavedCopy, clearSavedData } = setup(true, new Promise(resolve => { settle = resolve; }));
  const clearing = clearSavedData();
  answer(true);
  await vi.waitFor(() => expect(state.active.private).toBe(true));
  state.active = { ...state.active, id: 'copy' };
  settle({ saved: false, conflict: true });
  await clearing;
  expect(offerDeleteSavedCopy).not.toHaveBeenCalled();
});

it('no longer counts as the owner while it gives editing up', async () => {
  const { state, release, clearSavedData } = setup();
  const during: unknown[] = [];
  release.mockImplementation(async () => { during.push(state.ownership); return undefined; });
  const clearing = clearSavedData();
  answer(true);
  await clearing;
  expect(during).toEqual([undefined]);
});
