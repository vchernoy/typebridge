import { afterEach, expect, it, vi } from 'vitest';
import { initializeDrafts, type BootDeps } from './boot';
import { createEditorState } from './editor-state';
import type { StatusLine } from '../ui/status-line';
import { AUTOSAVE_OFF, STORAGE_SLOW, STORAGE_UNAVAILABLE } from '../editor/status';
import { openDraftDatabase } from '../editor/indexeddb';

vi.mock('../editor/drafts', async original => ({ ...await original<typeof import('../editor/drafts')>(), readActiveDraftId: () => null }));
vi.mock('../editor/indexeddb', () => ({ openDraftDatabase: vi.fn(), listStoredDrafts: async () => [], getStoredDraft: async () => undefined }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

/** Startup held at the database open, with the slow notice under the test's control. */
async function startHeld(mayWrite = true) {
  vi.stubGlobal('window', { location: { search: '' } });
  let open!: (db: IDBDatabase) => void, fail!: (error: Error) => void;
  vi.mocked(openDraftDatabase).mockReturnValueOnce(new Promise((resolve, reject) => { open = resolve; fail = reject; }));
  const state = createEditorState();
  let primary = '', risk = '', kind = 'progress';
  const status = {
    setSaveStatus: (text: string, next = 'progress') => { primary = text; risk = ''; kind = next; },
    updateStatus: (patch: { primary: string; risk: string }, next: string) => { ({ primary, risk } = patch); kind = next; },
    message: () => ({ primary, risk }), kind: () => kind,
  } as unknown as StatusLine;
  const field = { disabled: true };
  const deps = {
    ownerReady: Promise.resolve(), mayWrite: () => mayWrite, readPending: () => undefined, allocateNewDraft: () => state.active,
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

it('puts back the status the message replaced, with its risk and kind (#624)', async () => {
  const off = await startHeld(false);
  off.status.setSaveStatus(AUTOSAVE_OFF);
  off.slow();
  expect(off.primary()).toBe(STORAGE_SLOW);
  off.open(); await off.done;
  expect(off.primary()).toBe(AUTOSAVE_OFF);
  vi.clearAllMocks();
  const action = await startHeld();
  action.status.updateStatus({ primary: 'Text exported', risk: 'A warning' }, 'failure');
  action.slow(); action.open(); await action.done;
  expect(action.status.message()).toEqual({ primary: 'Text exported', risk: 'A warning' });
  expect(action.status.kind()).toBe('failure');
});

it('does not say Autosave is off over an opened document that is saved', async () => {
  const boot = await startHeld();
  boot.status.setSaveStatus(AUTOSAVE_OFF); // Turned off for the placeholder only.
  boot.slow(); boot.open(); await boot.done;
  expect(boot.primary()).toBe('');
});
