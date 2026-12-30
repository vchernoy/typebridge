import { inputRecord } from './reader-values';
import type { InputSnapshot } from './input-snapshot';
import { sameSharedCopy, type SharedCopyFields } from './shared-copy';
import { documentFields, sameFields, type DocumentFields, type DocumentFieldsInput } from './document-fields';
import { replayDocument, type ChangeRecord } from './change-log';
import type { EditorHistory } from './editor';
import { EDIT_OWNERSHIP_STORE, nextOwnershipFence, ownershipFenceAllowsWrite, type EditOwnershipRecord } from '../view/ownership';

export type StoredDraft = {
  id: string;
  title: string;
  text: string;
  /** Missing on pre-v6 rows means empty; UI binding is step 2b. */
  format?: 'plain' | 'markdown';
  find?: string;
  replace?: string;
  /** Reserved per-field histories; existing Undo/Redo behavior is unchanged in 2a. */
  titleHistory?: EditorHistory;
  findHistory?: EditorHistory;
  replaceHistory?: EditorHistory;
  updatedAt: number;
  history?: EditorHistory;
  revision: number;
  /**
   * Change-id of the last change-log record these four fields already contain (#37 R2c). Records of
   * this document after it continue this text; missing means 0 (rows from before the log).
   */
  upTo?: number;
  /**
   * When true, this document is private (#257): content/history typed while private are never
   * written. Missing means false. The flag is metadata written when going private so the
   * document reopens private.
   */
  private?: boolean;
  /** Input-policy generation; changes on creation or entering document-private mode. */
  inputEpoch?: string;
  /** Consented local working mirror, never a live capability or remote identity. */
  localLiveMirror?: true;
};
/** Policy belongs to the document; stale source snapshots must not roll it back. */
function withInputPolicy(next: StoredDraft, current?: StoredDraft): StoredDraft {
  const epoch = !current || (next.private && !current.private) ? crypto.randomUUID() : current.inputEpoch;
  if (epoch === undefined) delete next.inputEpoch; else next.inputEpoch = epoch;
  return next;
}
export type CommitResult =
  | { ok: true; draft: StoredDraft }
  | { ok: false; reason: 'conflict'; current: StoredDraft | undefined };

/** Credentials an editing owner presents to the write gate (#159 W4). */
export type WriteFence = { instanceId: string; fence: number };

/** The fence for this document no longer belongs to this window; nothing was written. */
export class EditOwnershipLostError extends Error {
  constructor() { super('Another window owns editing for this document'); this.name = 'EditOwnershipLostError'; }
}

const DATABASE = 'typebridge';
/**
 * Version 2 adds the editOwnership store; version 3 adds the changes store (#37 R2c).
 * Version 4 (#256, reverted) added a discardMarkers store; version 5 removes it again, so
 * browsers that already upgraded to 4 keep opening the database (#257).
 * Version 6 replaces the text/title log with field-tagged value-or-change records.
 * No log migration before v6: clear older changes during upgrade. Missing find/replace means empty.
 * Version 7 adds received shared links and reserved reader sidecars; preserve v6 change records.
 * Version 8 adds the versions store (older texts of saved documents, #37); nothing else changes.
 */
export const DATABASE_VERSION = 8;
/** Store added by version 4 and removed by version 5. */
const REMOVED_DISCARD_MARKERS = 'discardMarkers';
const STORE = 'documents';
const OWNERSHIP = EDIT_OWNERSHIP_STORE;
/** Change-log records, keyed [documentId, seq]. */
export const CHANGES_STORE = 'changes';
const CHANGES = CHANGES_STORE;
/** Older texts of saved documents (versions.ts), keyed [documentId, revision]. */
export const VERSIONS_STORE = 'versions';
const VERSIONS = VERSIONS_STORE;
/**
 * Everything the version list needs, as an index key: a key cursor reads it without loading texts.
 */
export const VERSION_KEYS = 'keys';

/**
 * After a save of `documentId` at `upTo`: delete every record another run wrote (it can never
 * continue this text) and `keepRun`'s records up to `upTo` (the text contains them).
 */
async function pruneChanges(store: IDBObjectStore, documentId: string, upTo: number, keepRun: string): Promise<void> {
  await request(store.delete(changesOf(documentId, upTo)));
  const records = await request(store.getAll(changesOf(documentId))) as ChangeRecord[];
  for (const record of records) {
    if (record.run !== keepRun) await request(store.delete([documentId, record.seq]));
  }
}

/** All four fields at the consistent prefix another run adds to the stored row. */
type LostState = DocumentFields;

/**
 * Crash recovery from the change log (#37 R2c): what other runs' records (not `keepRun`'s) add to
 * the stored row `current`. Undefined when they add nothing (or only reproduce the row's text and
 * title/find/replace). Recovery must compare every field, including search-only changes.
 */
async function replayOtherRuns(tx: IDBTransaction, current: StoredDraft | undefined, keepRun: string | undefined): Promise<LostState | undefined> {
  if (!current) return undefined;
  const records = (await request(tx.objectStore(CHANGES).getAll(changesOf(current.id))) as ChangeRecord[])
    .filter(record => record.run !== keepRun);
  const replay = replayDocument(current.id, current, current.upTo ?? 0, records);
  if (replay.applied === 0 || sameFields(replay, current)) return undefined;
  return documentFields(replay);
}

/**
 * Whether a journal recovery copy already holds exactly this lost state. Those copies are stored as
 * `recovery-<token>` with the journal's title + " (recovered)".
 */
async function hasJournalCopy(tx: IDBTransaction, lost: LostState): Promise<boolean> {
  const journalCopies = IDBKeyRange.bound('recovery-', 'recovery-\uffff');
  const copies = await request(tx.objectStore(STORE).getAll(journalCopies)) as StoredDraft[];
  const expected = { ...lost, title: lost.title + ' (recovered)' };
  return copies.some(copy => sameFields(documentFields(copy), expected));
}

/** Keep all four recovered fields as a new document "<title> (recovered)". */
async function addRecoveredCopy(tx: IDBTransaction, lost: LostState, recoveryId: string, now: number): Promise<StoredDraft> {
  const copy: StoredDraft = { ...lost, id: recoveryId, title: lost.title + ' (recovered)', updatedAt: now, revision: 1, upTo: 0 };
  await request(tx.objectStore(STORE).add(withInputPolicy(copy)));
  return copy;
}

/** All change records of `documentId` with change-id at most `upTo` (all when omitted). */
function changesOf(documentId: string, upTo = Number.MAX_SAFE_INTEGER): IDBKeyRange {
  return IDBKeyRange.bound([documentId, 0], [documentId, upTo]);
}

/** All kept versions of `documentId`, by primary key or by `VERSION_KEYS`. */
export function versionsOf(documentId: string): IDBKeyRange {
  return IDBKeyRange.bound([documentId, 0], [documentId, Number.MAX_SAFE_INTEGER]);
}

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

export function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

/** How long an open may take before `onSlow` is told. */
export const SLOW_OPEN_MS = 5000;

/**
 * Opens (and upgrades) the database. `onSlow` runs once when nothing has happened for a while, and
 * the open goes on: Firefox can leave out `blocked` while another tab holds an upgrade back (#441).
 */
export function openDraftDatabase(onVersionChange?: (cleared?: boolean) => void, onSlow?: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let blocked = false;
    const open = indexedDB.open(DATABASE, DATABASE_VERSION);
    const slow = onSlow && setTimeout(onSlow, SLOW_OPEN_MS);
    open.onupgradeneeded = event => {
      clearTimeout(slow);
      const db = open.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(OWNERSHIP)) db.createObjectStore(OWNERSHIP, { keyPath: 'documentId' });
      if (!db.objectStoreNames.contains(CHANGES)) db.createObjectStore(CHANGES, { keyPath: ['documentId', 'seq'] });
      else if (event.oldVersion < 6) open.transaction!.objectStore(CHANGES).clear();
      if (!db.objectStoreNames.contains('sharedItems')) db.createObjectStore('sharedItems', { keyPath: 'id' }).createIndex('digest', 'digest');
      if (!db.objectStoreNames.contains('readerStates')) db.createObjectStore('readerStates', { keyPath: 'id' });
      if (!db.objectStoreNames.contains(VERSIONS)) {
        db.createObjectStore(VERSIONS, { keyPath: ['documentId', 'revision'] })
          .createIndex(VERSION_KEYS, ['documentId', 'revision', 'savedAt', 'keptAt', 'size']);
      }
      if (db.objectStoreNames.contains(REMOVED_DISCARD_MARKERS)) db.deleteObjectStore(REMOVED_DISCARD_MARKERS);
    };
    open.onsuccess = () => {
      clearTimeout(slow);
      const db = open.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = event => { db.close(); onVersionChange?.(event.newVersion === null); };
      resolve(db);
    };
    open.onerror = () => { clearTimeout(slow); reject(open.error ?? new Error('Cannot open IndexedDB')); };
    open.onblocked = () => { clearTimeout(slow); blocked = true; reject(new Error('Database upgrade blocked. Close other TypeBridge tabs, then reload.')); };
  });
}

export async function listStoredDrafts(db: IDBDatabase): Promise<StoredDraft[]> {
  const tx = db.transaction(STORE, 'readonly');
  const done = finished(tx);
  const drafts = await request(tx.objectStore(STORE).getAll()) as StoredDraft[];
  await done;
  return drafts.map(draft => ({ ...draft, ...documentFields(draft) })).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getStoredDraft(db: IDBDatabase, id: string): Promise<StoredDraft | undefined> {
  const tx = db.transaction(STORE, 'readonly');
  const done = finished(tx);
  const draft = await request(tx.objectStore(STORE).get(id)) as StoredDraft | undefined;
  await done;
  return draft ? { ...draft, ...documentFields(draft) } : undefined;
}

/** Local-only evidence; never send source fields over the reuse channel. */
export type OwnedSharedCopySnapshot = SharedCopyFields & {
  documentId: string; revision: number; ownerInstanceId: string; fence: number;
};

export type OwnedSharedCopyCandidate = Pick<OwnedSharedCopySnapshot, 'documentId' | 'revision' | 'ownerInstanceId' | 'fence'>;

/** Bounded, deterministic metadata candidates only; eligibility is rechecked before commit. */
export async function listOwnedSharedCopies(
  db: IDBDatabase, fields: SharedCopyFields, excludedRecoveryIds: ReadonlySet<string> | undefined,
): Promise<OwnedSharedCopyCandidate[]> {
  if (!excludedRecoveryIds) return [];
  const tx = db.transaction([STORE, OWNERSHIP, CHANGES], 'readonly');
  const done = finished(tx);
  try {
    const rows = (await request(tx.objectStore(STORE).getAll()) as StoredDraft[])
      .filter(row => !excludedRecoveryIds.has(row.id) && (row.private === undefined || row.private === false)
        && (row.format === undefined || row.format === 'plain' || row.format === 'markdown') && sameSharedCopy(row, fields)
        && Number.isSafeInteger(row.revision) && row.revision > 0)
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const candidates: OwnedSharedCopyCandidate[] = [];
    for (const row of rows) {
      const owner = await request(tx.objectStore(OWNERSHIP).get(row.id)) as EditOwnershipRecord | undefined;
      if (!owner?.ownerInstanceId || !Number.isSafeInteger(owner.fence) || owner.fence < 1) continue;
      const keys = await request(tx.objectStore(CHANGES).getAllKeys(changesOf(row.id)));
      const upTo = row.upTo ?? 0;
      if (!Number.isSafeInteger(upTo) || upTo < 0 || keys.some(key => Array.isArray(key) && Number(key[1]) > upTo)) continue;
      candidates.push({ documentId: row.id, revision: row.revision, ownerInstanceId: owner.ownerInstanceId, fence: owner.fence });
      if (candidates.length === 16) break;
    }
    await done;
    return candidates;
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished. */ }
    void done.catch(() => undefined);
    throw error;
  }
}

/**
 * One readonly transaction observes row, fence and unapplied change records together.
 * Does not claim/release ownership, save, flush, prune recovery or open a connection.
 * This is a point-in-time snapshot, not proof that a remote Web Lock is held.
 */
export async function inspectOwnedSharedCopy(
  db: IDBDatabase,
  expected: Pick<OwnedSharedCopySnapshot, 'documentId' | 'revision' | 'ownerInstanceId' | 'fence'>,
  signal?: AbortSignal,
): Promise<OwnedSharedCopySnapshot | undefined> {
  const target = { documentId: expected.documentId, revision: expected.revision,
    ownerInstanceId: expected.ownerInstanceId, fence: expected.fence };
  if (signal?.aborted) throw new DOMException('Reuse inspection cancelled', 'AbortError');
  if (!target.documentId || !target.ownerInstanceId || !Number.isSafeInteger(target.revision)
      || target.revision < 1 || !Number.isSafeInteger(target.fence) || target.fence < 1) return undefined;
  const tx = db.transaction([STORE, OWNERSHIP, CHANGES], 'readonly');
  const done = finished(tx);
  const abort = (): void => { try { tx.abort(); } catch { /* Already finished. */ } };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const row = await request(tx.objectStore(STORE).get(target.documentId)) as StoredDraft | undefined;
    const owner = await request(tx.objectStore(OWNERSHIP).get(target.documentId)) as EditOwnershipRecord | undefined;
    const keys = await request(tx.objectStore(CHANGES).getAllKeys(changesOf(target.documentId)));
    await done;
    if (signal?.aborted) throw new DOMException('Reuse inspection cancelled', 'AbortError');
    if (!row || row.id !== target.documentId || row.revision !== target.revision
        || (row.private !== undefined && row.private !== false) || typeof row.text !== 'string'
        || typeof row.title !== 'string' || (row.format !== undefined && row.format !== 'plain' && row.format !== 'markdown')
        || !owner || owner.documentId !== target.documentId || owner.ownerInstanceId !== target.ownerInstanceId
        || owner.fence !== target.fence) return undefined;
    const upTo = row.upTo ?? 0;
    if (!Number.isSafeInteger(upTo) || upTo < 0 || keys.some(key => !Array.isArray(key)
        || typeof key[1] !== 'number' || !Number.isSafeInteger(key[1]) || key[1] < 0 || key[1] > upTo)) return undefined;
    return { documentId: row.id, revision: row.revision, ownerInstanceId: owner.ownerInstanceId,
      fence: owner.fence, title: row.title, text: row.text, format: documentFields(row).format };
  } catch (error) {
    abort();
    void done.catch(() => undefined);
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

/**
 * Shared Edit: atomic matching/create without touching any existing source/history.
 * This is the unowned fallback; active-owner confirmation is a separate protocol.
 * Private/owned/recovery candidates, including stale fences, stay ineligible here.
 */
export async function reuseOrCreateSharedCopy(
  db: IDBDatabase,
  copy: Omit<StoredDraft, 'revision'> & SharedCopyFields,
  excludedRecoveryIds: ReadonlySet<string> | undefined,
  signal?: AbortSignal,
  allowed: () => boolean = () => true,
  initialInputs?: InputSnapshot,
): Promise<{ draft: StoredDraft; reused: boolean }> {
  const assertCurrent = (): void => {
    if (signal?.aborted || !allowed()) throw new DOMException('Copy cancelled', 'AbortError');
  };
  assertCurrent();
  const tx = db.transaction(initialInputs?.values.length ? [STORE, OWNERSHIP, CHANGES, 'readerStates'] : [STORE, OWNERSHIP, CHANGES], 'readwrite');
  const done = finished(tx);
  const abort = (): void => { try { tx.abort(); } catch { /* Already completed. */ } };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const store = tx.objectStore(STORE);
    const candidates = (await request(store.getAll()) as StoredDraft[])
      .filter(row => excludedRecoveryIds && !excludedRecoveryIds.has(row.id) && !row.private && sameSharedCopy(row, copy))
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    assertCurrent();
    for (const candidate of candidates) {
      const owner = await request(tx.objectStore(OWNERSHIP).get(candidate.id)) as EditOwnershipRecord | undefined;
      assertCurrent();
      if (owner?.ownerInstanceId) continue;
      const changes = await request(tx.objectStore(CHANGES).getAllKeys(changesOf(candidate.id)));
      assertCurrent();
      if (changes.some(key => Array.isArray(key) && Number(key[1]) > (candidate.upTo ?? 0))) continue;
      await done;
      assertCurrent();
      return { draft: { ...candidate, ...documentFields(candidate) }, reused: true };
    }
    const draft: StoredDraft = { ...copy, ...documentFields(copy), revision: 1, upTo: 0 };
    assertCurrent();
    await request(store.add(withInputPolicy(draft)));
    assertCurrent();
    if (initialInputs?.values.length) {
      const id = 'editable:' + draft.id;
      const row = inputRecord({ id, version: initialInputs.version, revision: 1, inputs: initialInputs.values }, id);
      if (!row) throw new Error('Copy inputs exceed local storage limits');
      await request(tx.objectStore('readerStates').add(row));
      assertCurrent();
    }
    await done;
    assertCurrent();
    return { draft, reused: false };
  } catch (error) {
    try { tx.abort(); } catch { /* Already completed. */ }
    void done.catch(() => undefined);
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

/** Atomic compare-and-swap; expectedRevision=0 means a new document. */
export async function commitDraft(
  db: IDBDatabase,
  draft: Omit<StoredDraft, 'revision'>,
  expectedRevision: number
): Promise<CommitResult> {
  const tx = db.transaction(STORE, 'readwrite');
  const done = finished(tx);
  try {
    const store = tx.objectStore(STORE);
    const current = await request(store.get(draft.id)) as StoredDraft | undefined;
    if ((current?.revision ?? 0) !== expectedRevision) {
      await done;
      return { ok: false, reason: 'conflict', current };
    }
    const next = withInputPolicy({ ...draft, ...documentFields(draft), revision: expectedRevision + 1 }, current);
    await request(store.put(next));
    await done;
    return { ok: true, draft: next };
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}

/**
 * Fence check inside a write transaction (#159 W4): an editing owner's write commits only while
 * the stored fence still names this window and fence value. Throws to abort the whole transaction.
 */
async function assertEditOwner(tx: IDBTransaction, documentId: string, owner: WriteFence | undefined): Promise<void> {
  if (!owner) return;
  const record = await request(tx.objectStore(OWNERSHIP).get(documentId)) as EditOwnershipRecord | undefined;
  if (!ownershipFenceAllowsWrite(record, owner.instanceId, owner.fence)) throw new EditOwnershipLostError();
}

/**
 * Commit the expected revision or atomically preserve the entire edit as a new draft.
 * With `owner`, the fence for `draft.id` is verified in the same transaction; a mismatch writes nothing.
 * Revision CAS still guards against app versions that do not take part in ownership.
 * A commit also deletes the document's change records up to its `upTo`, which the text now
 * contains (#37 R2c). A conflict copy is a new document with no change log (`upTo` 0).
 * A commit that makes the document private also deletes its older versions. `replaced` is the row
 * the commit overwrote, for the caller to keep as a version (versions.ts).
 */
async function commitAttempt(
  db: IDBDatabase,
  draft: Omit<StoredDraft, 'revision'>,
  expectedRevision: number,
  copyId: string,
  owner?: WriteFence,
  /**
   * The editing run that continues this text (#37 R2c): the commit keeps only its records
   * after `upTo`, and first saves what other runs' records add to the stored text as a recovered
   * copy with id `recoveryId`. Without it (a new document from import or a share link), only
   * records up to `upTo` are removed.
   */
  changes?: { keepRun: string; recoveryId: string },
): Promise<{ draft: StoredDraft; conflict: boolean; recovered?: StoredDraft; replaced?: StoredDraft }> {
  if (!copyId || copyId === draft.id) throw new Error('Conflict copy requires a distinct ID');
  const tx = db.transaction(
    [STORE, CHANGES, ...(owner ? [OWNERSHIP] : []), ...(draft.private ? [VERSIONS] : [])], 'readwrite');
  const done = finished(tx);
  try {
    await assertEditOwner(tx, draft.id, owner);
    const store = tx.objectStore(STORE);
    const current = await request(store.get(draft.id)) as StoredDraft | undefined;
    const conflict = (current?.revision ?? 0) !== expectedRevision;
    const next: StoredDraft = conflict
      ? { ...draft, ...documentFields(draft), id: copyId, title: draft.title + ' (conflict copy)', revision: 1, upTo: 0 }
      : { ...draft, ...documentFields(draft), revision: expectedRevision + 1, upTo: draft.upTo ?? 0 };
    withInputPolicy(next, conflict ? undefined : current);
    let recovered: StoredDraft | undefined;
    if (conflict) {
      await request(store.add(next));
      if (changes) {
        // The copy now contains this run's edits. They must not be salvaged again onto the
        // foreign revision under the original id. Keep other runs and documents untouched.
        const log = tx.objectStore(CHANGES);
        const records = await request(log.getAll(changesOf(draft.id))) as ChangeRecord[];
        for (const record of records) {
          if (record.run === changes.keepRun) await request(log.delete([draft.id, record.seq]));
        }
      }
    }
    else {
      await request(store.put(next));
      if (next.private) await request(tx.objectStore(VERSIONS).delete(versionsOf(next.id)));
      if (changes) {
        // Other runs' lost state is kept as a copy before their records go, unless this very
        // commit stores all four fields (same transaction, so it is durable either way).
        const lost = await replayOtherRuns(tx, current, changes.keepRun);
        if (current && lost !== undefined && !sameFields(lost, next)) {
          recovered = await addRecoveredCopy(tx, lost, changes.recoveryId, draft.updatedAt);
        }
        await pruneChanges(tx.objectStore(CHANGES), next.id, next.upTo ?? 0, changes.keepRun);
      } else if (next.upTo) await request(tx.objectStore(CHANGES).delete(changesOf(next.id, next.upTo)));
    }
    await done;
    return { draft: next, conflict, ...(recovered ? { recovered } : {}), ...(current && !conflict ? { replaced: current } : {}) };
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}


/**
 * A full browser store may still have room for the current edit after dropping one old version.
 * Recheck both fences before deleting; never discard the newest version or another document's.
 */
async function freeOldestVersion(
  db: IDBDatabase, draft: Omit<StoredDraft, 'revision'>, expectedRevision: number, owner: WriteFence | undefined,
): Promise<boolean> {
  if (!owner) return false;
  const tx = db.transaction([STORE, OWNERSHIP, VERSIONS], 'readwrite');
  const done = finished(tx);
  try {
    await assertEditOwner(tx, draft.id, owner);
    const row = await request(tx.objectStore(STORE).get(draft.id)) as StoredDraft | undefined;
    if (!row || row.private || row.revision !== expectedRevision || row.inputEpoch !== draft.inputEpoch) {
      await done;
      return false;
    }
    const store = tx.objectStore(VERSIONS);
    // Primary keys are [documentId, revision], oldest first. Only keys, never old texts, are read.
    const keys = await request(store.getAllKeys(versionsOf(draft.id), 2));
    if (keys.length < 2) { await done; return false; }
    await request(store.delete(keys[0]!));
    await done;
    return true;
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}

/** Commit with one quota recovery attempt; the retry keeps the original revision and owner fences. */
export async function commitOrCreateConflictCopy(
  ...args: Parameters<typeof commitAttempt>
): ReturnType<typeof commitAttempt> {
  try { return await commitAttempt(...args); }
  catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error;
    const [db, draft, expectedRevision, , owner] = args;
    if (!await freeOldestVersion(db, draft, expectedRevision, owner)) throw error;
    return commitAttempt(...args);
  }
}


/**
 * Ownership-fenced update of only the `private` flag (#257). Never changes text, title,
 * history or upTo. Never overrides a revision conflict (CAS). Used when the last full save
 * before going private failed but the flag must still become durable. Setting the flag also
 * deletes the document's older versions, like a full save that makes it private (#37).
 */
export async function updateDocumentPrivateFlag(
  db: IDBDatabase,
  documentId: string,
  privateFlag: boolean,
  expectedRevision: number,
  owner: WriteFence,
): Promise<
  | { ok: true; draft: StoredDraft }
  | { ok: false; reason: 'conflict' | 'missing'; current: StoredDraft | undefined }
> {
  if (!owner?.instanceId || !Number.isSafeInteger(owner.fence)) throw new EditOwnershipLostError();
  const tx = db.transaction([STORE, OWNERSHIP, VERSIONS], 'readwrite');
  const done = finished(tx);
  try {
    await assertEditOwner(tx, documentId, owner);
    const store = tx.objectStore(STORE);
    const current = await request(store.get(documentId)) as StoredDraft | undefined;
    if (!current) {
      await done;
      return { ok: false, reason: 'missing', current: undefined };
    }
    if (current.revision !== expectedRevision) {
      await done;
      return { ok: false, reason: 'conflict', current };
    }
    // Missing means false — omit the field when clearing rather than storing false.
    const next: StoredDraft = { ...current };
    if (privateFlag) next.private = true;
    else delete next.private;
    withInputPolicy(next, current);
    await request(store.put(next));
    if (privateFlag) await request(tx.objectStore(VERSIONS).delete(versionsOf(documentId)));
    await done;
    return { ok: true, draft: next };
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}

/**
 * Remove every change-log record for `documentId` (#37 R2c 2d-2 / #254). Used when the user
 * explicitly discards unsaved edits so salvage cannot resurrect them. Requires the ownership
 * fence: never clears without it, so a stale window cannot wipe another owner's log. Clears all
 * runs of this document — the fence holder is the only live writer; crashed runs were salvaged
 * at ownership, and open-time kept records match the text being discarded.
 */
export async function clearDocumentChanges(
  db: IDBDatabase, documentId: string, owner: WriteFence,
): Promise<void> {
  // Require a fence at runtime too: a missing owner must not fall through assertEditOwner's no-op.
  if (!owner?.instanceId || !Number.isSafeInteger(owner.fence)) throw new EditOwnershipLostError();
  const tx = db.transaction([CHANGES, OWNERSHIP], 'readwrite');
  const done = finished(tx);
  try {
    await assertEditOwner(tx, documentId, owner);
    await request(tx.objectStore(CHANGES).delete(changesOf(documentId)));
    await done;
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}

/**
 * Delete only the exact revision selected by the user, with its change log and older versions. With `owner`, the fence is verified in the
 * same transaction. `dropOwnership` also removes the fence record (the document is gone for good);
 * keep it when this window goes on editing the same id privately.
 */
export async function deleteStoredDraft(
  db: IDBDatabase,
  id: string,
  revision: number,
  owner?: WriteFence,
  dropOwnership = false,
): Promise<boolean> {
  const tx = db.transaction([STORE, CHANGES, VERSIONS, 'readerStates', ...(owner ? [OWNERSHIP] : [])], 'readwrite');
  const done = finished(tx);
  try {
    await assertEditOwner(tx, id, owner);
    const store = tx.objectStore(STORE);
    const current = await request(store.get(id)) as StoredDraft | undefined;
    if ((current?.revision ?? 0) !== revision) { await done; return false; }
    if (current) await request(store.delete(id));
    await request(tx.objectStore('readerStates').delete('editable:' + id));
    // The change log continued the deleted text; it must never be replayed onto a later one.
    await request(tx.objectStore(CHANGES).delete(changesOf(id)));
    await request(tx.objectStore(VERSIONS).delete(versionsOf(id)));
    if (owner && dropOwnership) await request(tx.objectStore(OWNERSHIP).delete(id));
    await done;
    return true;
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}

/**
 * Record this window as the editing owner of `documentId` with the next fence value. Call only
 * while holding the document's edit-owner Web Lock, so cooperating windows cannot interleave.
 */
export async function claimEditOwnership(db: IDBDatabase, documentId: string, instanceId: string, now: number): Promise<number> {
  const tx = db.transaction(OWNERSHIP, 'readwrite');
  const done = finished(tx);
  try {
    const store = tx.objectStore(OWNERSHIP);
    const current = await request(store.get(documentId)) as EditOwnershipRecord | undefined;
    const record: EditOwnershipRecord = { documentId, ownerInstanceId: instanceId, fence: nextOwnershipFence(current), updatedAt: now };
    await request(store.put(record));
    await done;
    return record.fence;
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}

/**
 * Give up a fence this window still holds, so a late write from it cannot land. A record that
 * names another owner is left alone. For a document with no stored row the record is removed;
 * otherwise the fence value is kept so the next owner's fence keeps increasing.
 */
export async function releaseEditOwnership(db: IDBDatabase, documentId: string, owner: WriteFence, now: number): Promise<void> {
  const tx = db.transaction([STORE, OWNERSHIP], 'readwrite');
  const done = finished(tx);
  try {
    const store = tx.objectStore(OWNERSHIP);
    const current = await request(store.get(documentId)) as EditOwnershipRecord | undefined;
    if (ownershipFenceAllowsWrite(current, owner.instanceId, owner.fence)) {
      const row = await request(tx.objectStore(STORE).getKey(documentId));
      if (row === undefined) await request(store.delete(documentId));
      else await request(store.put({ ...current!, ownerInstanceId: '', updatedAt: now }));
    }
    await done;
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}

/**
 * Append one change record (#37 R2c). With `owner`, the fence is verified in the same
 * transaction, so a window that lost editing cannot extend the log. `put` replaces a record a
 * crashed earlier run left at the same change-id: replay never mixes runs.
 */
export async function appendChange(db: IDBDatabase, record: ChangeRecord, owner?: WriteFence): Promise<void> {
  const tx = db.transaction(owner ? [CHANGES, OWNERSHIP] : CHANGES, 'readwrite');
  const done = finished(tx);
  try {
    await assertEditOwner(tx, record.documentId, owner);
    await request(tx.objectStore(CHANGES).put(record));
    await done;
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}

/** The change records of `documentId`, in change-id order. */
export async function listChanges(db: IDBDatabase, documentId: string): Promise<ChangeRecord[]> {
  const tx = db.transaction(CHANGES, 'readonly');
  const done = finished(tx);
  const records = await request(tx.objectStore(CHANGES).getAll(changesOf(documentId))) as ChangeRecord[];
  await done;
  return records;
}

/**
 * When a window starts editing `documentId` (#37 R2c): changes another run left after the stored
 * row (a window that crashed or was killed) are replayed and kept as a recovered copy, and those
 * records are removed, in one transaction under the ownership fence. `keepRun` is this window's
 * own run, if it has one. Returns the copy, or undefined when nothing was lost or the lost text
 * and title are what this window shows (then the records stay until a save commits them).
 */
export async function salvageChanges(
  db: IDBDatabase, documentId: string, owner: WriteFence, recoveryId: string, keepRun: string | undefined, now: number,
  /**
   * All four fields this window shows (e.g. a reload backup or a handoff). When the lost state is
   * exactly the same, no copy is made and the records are kept: shown state is not stored yet.
   */
  shown?: DocumentFieldsInput,
): Promise<StoredDraft | undefined> {
  const tx = db.transaction([STORE, OWNERSHIP, CHANGES], 'readwrite');
  const done = finished(tx);
  try {
    await assertEditOwner(tx, documentId, owner);
    const current = await request(tx.objectStore(STORE).get(documentId)) as StoredDraft | undefined;
    const lost = await replayOtherRuns(tx, current, keepRun);
    // Shown fields are not durable (a reload backup, a handoff): when they are the lost
    // state, keep the records; the save that commits them removes them (#252 review, #37 2d-1).
    if (lost !== undefined && shown !== undefined && sameFields(lost, shown)) {
      await done;
      return undefined;
    }
    // The emergency journal can hold the same lost state, and Recover may already have made it a copy
    // in another tab (#689): drop the records without a second, identical copy.
    const recovered = current && lost !== undefined && !await hasJournalCopy(tx, lost)
      ? await addRecoveredCopy(tx, lost, recoveryId, now) : undefined;
    const store = tx.objectStore(CHANGES);
    const records = await request(store.getAll(changesOf(documentId))) as ChangeRecord[];
    for (const record of records) {
      if (record.run !== keepRun) await request(store.delete([documentId, record.seq]));
    }
    await done;
    return recovered;
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}
