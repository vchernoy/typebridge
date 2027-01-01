import { beforeEach, expect, it, vi } from 'vitest';
import { deleteStoredDraft, EditOwnershipLostError } from '../editor/indexeddb';
import { askConfirmChoice } from '../ui/confirm-dialog';
import type { StatusLine } from '../ui/status-line';
import { createEditorState } from './editor-state';
import { createSavedCopyDeletion } from './saved-copy-deletion';

vi.mock('../editor/indexeddb', async importOriginal => ({
  ...await importOriginal<typeof import('../editor/indexeddb')>(),
  deleteStoredDraft: vi.fn(),
}));
vi.mock('../ui/confirm-dialog', () => ({ askConfirmChoice: vi.fn() }));

const NOT_DELETED = 'Could not delete saved document; current text is kept';
let answer: (deleteSaved: boolean) => void;

beforeEach(() => {
  vi.mocked(deleteStoredDraft).mockReset().mockResolvedValue(true);
  vi.mocked(askConfirmChoice).mockReset().mockReturnValue(new Promise(resolve => { answer = resolve; }));
});

function setup() {
  const state = createEditorState();
  state.active = { id: 'doc', title: 'T', text: 'saved', updatedAt: 1, revision: 3 };
  state.db = {} as IDBDatabase;
  state.ownership = { documentId: 'doc', writeFence: async () => ({ instanceId: 'i', fence: 1 }) } as never;
  const said: string[] = [];
  const status = { announceAction: (text: string) => { said.push(text); }, clearNotices: () => undefined } as unknown as StatusLine;
  const deps = {
    autosave: {} as HTMLElement,
    workspace: { setDirty: vi.fn() },
    transferFrozen: () => false,
    saver: { drainChanges: async () => undefined },
    abandonChangeRun: vi.fn(),
    refreshDrafts: async () => undefined,
    loseOwnership: vi.fn(),
    postSignal: vi.fn(),
    clearDocumentBackups: vi.fn(() => true),
    documentCleared: vi.fn(),
  };
  return { state, said, deps, ...createSavedCopyDeletion(state, status, deps) };
}

it.each([
  ['another document is shown', (state: ReturnType<typeof setup>['state']) => { state.active = { ...state.active, id: 'other' }; }],
  ['the window lost editing', (state: ReturnType<typeof setup>['state']) => { state.editBlock = 'other-window' as never; }],
  ['editing was lost and taken again', (state: ReturnType<typeof setup>['state']) => { state.ownership = { ...state.ownership! }; }],
  ['a document switch started', (state: ReturnType<typeof setup>['state']) => { state.transitioning = true; }],
])('deletes nothing when, while the question was open, %s', async (_name, change) => {
  const { state, said, deps, offerDeleteSavedCopy } = setup();
  const offer = offerDeleteSavedCopy();
  change(state);
  answer(true);
  expect(await offer).toEqual({ skipAutosaveOff: true });
  expect(deleteStoredDraft).not.toHaveBeenCalled();
  expect(deps.abandonChangeRun).not.toHaveBeenCalled();
  expect(said).toEqual([NOT_DELETED]);
});

it('gives editing up when the fence was lost, and keeps the backups', async () => {
  const { said, deps, offerDeleteSavedCopy } = setup();
  vi.mocked(deleteStoredDraft).mockRejectedValue(new EditOwnershipLostError());
  const offer = offerDeleteSavedCopy();
  answer(true);
  expect(await offer).toEqual({ skipAutosaveOff: true });
  expect(deps.loseOwnership).toHaveBeenCalledOnce();
  expect(deps.clearDocumentBackups).not.toHaveBeenCalled();
  expect(said).toEqual([NOT_DELETED]);
});

it('does not ask again, or name the short links, when the deletion was already confirmed', async () => {
  const { state, said, deps, offerDeleteSavedCopy } = setup();
  deps.clearDocumentBackups.mockReturnValue(false);
  expect(await offerDeleteSavedCopy(true)).toEqual({ skipAutosaveOff: false });
  expect(askConfirmChoice).not.toHaveBeenCalled();
  expect(deps.documentCleared).toHaveBeenCalledWith('doc');
  expect(state.active).toMatchObject({ revision: 0, private: true });
  expect(said).toEqual([]);
});
