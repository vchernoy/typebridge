import { afterEach, expect, it, vi } from 'vitest';
import { initializeDrafts, type BootDeps } from './boot';
import { createEditorState } from './editor-state';
import type { StatusLine } from '../ui/status-line';
import { STORAGE_SLOW, STORAGE_UNAVAILABLE } from '../editor/status';
import { openDraftDatabase } from '../editor/indexeddb';

vi.mock('../editor/drafts', async original => ({ ...await original<typeof import('../editor/drafts')>(), readActiveDraftId: () => null }));
vi.mock('../editor/indexeddb', () => ({ openDraftDatabase: vi.fn(), listStoredDrafts: async () => [], getStoredDraft: async () => undefined }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

/** Startup held at the database open, with the slow notice under the test's control. */
async function startHeld() {
  vi.stubGlobal('window', { location: { search: '' } });
  let open!: (db: IDBDatabase) => void, fail!: (error: Error) => void;
  vi.mocked(openDraftDatabase).mockReturnValueOnce(new Promise((resolve, reject) => { open = resolve; fail = reject; }));
  const state = createEditorState();
  let primary = '';
  const status = { setSaveStatus: (text: string) => { primary = text; }, message: () => ({ primary }) } as unknown as StatusLine;
  const field = { disabled: true };
  const deps = {
    ownerReady: Promise.resolve(), readPending: () => undefined, allocateNewDraft: () => state.active,
    acquireFor: async () => ({ block: '', generation: 0 }), installOwnership: () => {}, rememberActive: () => {},
    showDraft: () => {}, renderDrafts: () => {}, updateStats: () => {}, writingPosition: { prune: () => {}, restore: () => {} },
    applyEditAccess: () => {}, field, draftSelect: {}, draftTitle: {}, restoreFocusMode: () => {},
    renderRecovery: async () => {}, finishInitialization: () => {},
  } as unknown as BootDeps;
  const done = initializeDrafts(state, status, deps);
  await vi.waitFor(() => expect(openDraftDatabase).toHaveBeenCalledOnce());
  return { state, status, field, done, primary: () => primary, open: () => { open({} as IDBDatabase); }, fail,
    slow: () => { vi.mocked(openDraftDatabase).mock.calls[0]![1]!(); } };
}

it('shows that storage is slow, then starts the editor and clears the message (#441)', async () => {
  const boot = await startHeld();
  expect(boot.primary()).toBe('');
  boot.slow();
  expect(boot.primary()).toBe(STORAGE_SLOW);
  expect(boot.state.storageProblem).toBe('');
  expect(boot.field.disabled).toBe(true);
  boot.open(); await boot.done;
  expect(boot.primary()).toBe('');
  expect(boot.field.disabled).toBe(false);
});

it('keeps a newer status, and a failure replaces the message', async () => {
  const newer = await startHeld();
  newer.slow(); newer.status.setSaveStatus('Settings saved');
  newer.open(); await newer.done;
  expect(newer.primary()).toBe('Settings saved');
  vi.clearAllMocks();
  const failed = await startHeld();
  failed.slow(); failed.fail(new Error('broken')); await failed.done;
  expect(failed.primary()).toBe(STORAGE_UNAVAILABLE);
});

it('does not write over a storage clear that happened meanwhile', async () => {
  const boot = await startHeld();
  boot.state.storageGeneration++;
  boot.slow();
  expect(boot.primary()).toBe('');
});
