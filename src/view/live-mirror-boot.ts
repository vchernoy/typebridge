/** Force a separate local mirror without invoking ordinary recovery-selection
 * boot. Uses the same existing database, ownership, editor load and Saver. */
import type { StoredDraft } from '../editor/indexeddb';
import type { EditorState } from './editor-state';
import type { EditAccess } from './documents';
import type { SaveResult } from './saver';
import type { Workspace } from './workspace';
import type { LiveHostSeed } from './live-document-host';

interface LiveMirrorBootDeps {
  active: () => boolean;
  privateNow: () => boolean;
  openDatabase: () => Promise<IDBDatabase>;
  get: (db: IDBDatabase, id: string) => Promise<StoredDraft | undefined>;
  acquire: (id: string) => Promise<EditAccess>;
  install: (access: EditAccess) => void;
  show: () => void;
  persist: () => Promise<SaveResult>;
  workspace: Workspace;
}

export async function initializeLiveMirror(state: EditorState, seed: LiveHostSeed, deps: LiveMirrorBootDeps): Promise<void> {
  let db: IDBDatabase | undefined, access: EditAccess | undefined;
  const generation = state.storageGeneration;
  const current = () => deps.active() && !deps.privateNow() && generation === state.storageGeneration && !state.storageCleared;
  const requireCurrent = () => { if (!current()) throw new Error('Live mirror boot unavailable'); };
  try {
    requireCurrent();
    // View hosts stay memory-only until explicit recovery. Do not even open
    // the ordinary document database on a passive link open.
    if (seed.mode === 'view') {
      state.active = structuredClone(seed.draft); state.drafts = [];
      deps.show(); requireCurrent();
      if (deps.workspace.documentId() !== seed.draft.id) throw new Error('Live mirror mount changed identity');
      return;
    }
    db = await deps.openDatabase(); requireCurrent();
    // Check only the generated local id; never enumerate or select existing docs.
    if (await deps.get(db, seed.draft.id)) throw new Error('Live mirror identity already used');
    requireCurrent();
    state.db = db; state.drafts = [];
    state.active = { ...structuredClone(seed.draft), localLiveMirror: true };
    if (seed.mode === 'edit') {
      access = await deps.acquire(seed.draft.id); requireCurrent();
      if (!access.ownership || access.block || access.ownership.documentId !== seed.draft.id) throw new Error('Live mirror ownership unavailable');
      if (await deps.get(db, seed.draft.id)) throw new Error('Live mirror identity already used');
      requireCurrent();
    }
    deps.show();
    if (deps.workspace.documentId() !== seed.draft.id) throw new Error('Live mirror mount changed identity');
    if (access) { deps.install(access); access = undefined; }
    if (seed.mode === 'edit') {
      // Commit the actual baseline first. Otherwise a crash before the first edit
      // commit has no ordinary snapshot on which to replay the existing change log.
      deps.workspace.setDirty(true); deps.workspace.bumpContentRevision();
      const saved = await deps.persist(); requireCurrent();
      if (!saved.saved || saved.conflict || state.active.id !== seed.draft.id || state.active.revision < 1 || deps.workspace.dirty()) throw new Error('Live mirror local save unavailable');
    }
    requireCurrent();
  } catch {
    await access?.ownership?.release().catch(() => undefined);
    const held = state.ownership; state.ownership = undefined; await held?.release().catch(() => undefined);
    db?.close(); state.db = undefined;
    throw new Error('Live mirror boot unavailable');
  }
}


/** On detach, the remote session has already stopped and editors are frozen.
 * Local plaintext persistence was expressly consented on Edit launch; allow
 * the ordinary Saver to finish (or keep its recovery journal/change log) and
 * release its fence BEFORE closing the database. Never clear recovery records
 * just because the remote link was revoked or transport aborted. */
export async function releaseLiveMirror(state: EditorState, deps: {
  cancel: () => void;
  inFlight: () => Promise<SaveResult> | undefined;
  preserve: () => Promise<void>;
  drain: () => Promise<void>;
}): Promise<void> {
  const db = state.db;
  deps.cancel();
  try { await deps.inFlight(); } catch { /* Preserve the ordinary journal. */ }
  try { await deps.preserve(); } catch { /* Keep visible text and recovery. */ }
  try { await deps.drain(); } catch { /* Existing local recovery is not discarded. */ }
  deps.cancel();
  const held = state.ownership;
  state.ownership = undefined;
  try { await held?.release(); } catch { /* Browser relinquishes lock on page close. */ }
  if (state.db === db) state.db = undefined;
  db?.close();
}
