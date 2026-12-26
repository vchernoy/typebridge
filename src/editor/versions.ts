/**
 * Older texts of saved documents (#37). A version is the row a save replaced: title, text and
 * format, without Undo, Find or input values. It is written after that save, in its own
 * transaction, and never changes the document row.
 */
import { finished, request, VERSION_KEYS, VERSIONS_STORE, versionsOf, type StoredDraft } from './indexeddb';

/** What the version list shows, readable without loading the text. */
export type VersionInfo = {
  documentId: string;
  /** The document's revision that held this text. */
  revision: number;
  /** When that revision was saved. */
  savedAt: number;
  /** When it became a version; versions are at least KEEP_EVERY_MS apart by this time. */
  keptAt: number;
  /** Bytes of the text as stored, about 2 per character. */
  size: number;
};
export type StoredVersion = VersionInfo & Pick<StoredDraft, 'title' | 'text' | 'format'>;

export const KEEP_EVERY_MS = 30 * 60 * 1000;
export const NEWEST_KEPT = 10;
export const VERSIONS_MAX = 30;
export const VERSIONS_MAX_BYTES = 5 * 1024 * 1024;

export const KEEP_HISTORY_KEY = 'typebridge.keepHistory.v1';
/** Settings → Saving → Keep document history; on by default, off when it cannot be read. */
export function keepHistory(): boolean {
  try { return localStorage.getItem(KEEP_HISTORY_KEY) !== 'off'; } catch { return false; }
}
export function setKeepHistory(on: boolean): void {
  localStorage.setItem(KEEP_HISTORY_KEY, on ? 'on' : 'off');
}

/** Within KEEP_EVERY_MS after `start`; a start in the future (the clock moved back) does not count. */
function recent(start: number | undefined, now: number): boolean {
  return start !== undefined && now >= start && now - start < KEEP_EVERY_MS;
}

/**
 * The versions to drop, given all of one document's, newest first: keep the newest 10, then the
 * last of each day, at most 30 and 5 MB together. The newest is always kept.
 */
export function versionsToDrop<T extends Pick<VersionInfo, 'savedAt' | 'size'>>(newestFirst: readonly T[]): T[] {
  let count = 0, bytes = 0, day = '', full = false;
  return newestFirst.filter((version, index) => {
    const its = new Date(version.savedAt).toDateString();
    const lastOfDay = its !== day;
    day = its;
    if (index >= NEWEST_KEPT && !lastOfDay) return true;
    full ||= index > 0 && (count >= VERSIONS_MAX || bytes + version.size > VERSIONS_MAX_BYTES);
    if (full) return true;
    count++; bytes += version.size;
    return false;
  });
}

/** Newest first, without loading any text. */
function readInfo(store: IDBObjectStore, documentId: string): Promise<VersionInfo[]> {
  return new Promise((resolve, reject) => {
    const found: VersionInfo[] = [];
    const cursor = store.index(VERSION_KEYS).openKeyCursor(versionsOf(documentId), 'prev');
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) { resolve(found); return; }
      const [id, revision, savedAt, keptAt, size] = at.key as [string, number, number, number, number];
      found.push({ documentId: id, revision, savedAt, keptAt, size });
      at.continue();
    };
  });
}

/**
 * Keep `replaced`, a row that a save has just overwritten, unless the document has a recent
 * version or already keeps this text. The stored row is read in the same transaction: a document
 * that was deleted, or made private, since that save gets no version. Resolves to the start of the
 * current 30 minutes, or undefined when nothing may be kept.
 */
export async function keepVersion(db: IDBDatabase, replaced: StoredDraft, now: number, allowed: () => boolean): Promise<number | undefined> {
  const tx = db.transaction(['documents', VERSIONS_STORE], 'readwrite');
  const done = finished(tx);
  try {
    const store = tx.objectStore(VERSIONS_STORE);
    const kept = await readInfo(store, replaced.id);
    const newest = kept[0];
    if (newest && recent(newest.keptAt, now)) { await done; return newest.keptAt; }
    const row = await request(tx.objectStore('documents').get(replaced.id)) as StoredDraft | undefined;
    // inputEpoch changes when a document goes private or is created again under the same id.
    if (!row || row.private || row.inputEpoch !== replaced.inputEpoch || row.revision <= replaced.revision || !allowed()) {
      await done;
      return undefined;
    }
    const { id, revision, title, text, format, updatedAt } = replaced;
    const version: StoredVersion = {
      documentId: id, revision, title, text, ...(format ? { format } : {}),
      savedAt: Number.isFinite(updatedAt) ? updatedAt : now, keptAt: now, size: 2 * text.length,
    };
    if (newest?.size === version.size) {
      const last = await request(store.get([id, newest.revision])) as StoredVersion | undefined;
      if (last && last.text === text && last.title === title && (last.format ?? 'plain') === (format ?? 'plain')) {
        await done;
        return now;
      }
    }
    await request(store.put(version));
    for (const old of versionsToDrop([version, ...kept])) await request(store.delete([id, old.revision]));
    await done;
    return now;
  } catch (error) {
    try { tx.abort(); } catch { /* Already finished or aborted. */ }
    void done.catch(() => undefined);
    throw error;
  }
}

/** The versions of `documentId`, newest first, without their texts. */
export async function listVersions(db: IDBDatabase, documentId: string): Promise<VersionInfo[]> {
  const tx = db.transaction(VERSIONS_STORE, 'readonly');
  const done = finished(tx);
  const versions = await readInfo(tx.objectStore(VERSIONS_STORE), documentId);
  await done;
  return versions;
}

export async function getVersion(db: IDBDatabase, documentId: string, revision: number): Promise<StoredVersion | undefined> {
  const tx = db.transaction(VERSIONS_STORE, 'readonly');
  const done = finished(tx);
  const version = await request(tx.objectStore(VERSIONS_STORE).get([documentId, revision])) as StoredVersion | undefined;
  await done;
  return version;
}

/** Delete one document's versions; the document stays as it is. */
export async function deleteVersions(db: IDBDatabase, documentId: string): Promise<void> {
  const tx = db.transaction(VERSIONS_STORE, 'readwrite');
  const done = finished(tx);
  tx.objectStore(VERSIONS_STORE).delete(versionsOf(documentId));
  await done;
}

/** Number of versions of all documents. */
export async function countVersions(db: IDBDatabase): Promise<number> {
  const tx = db.transaction(VERSIONS_STORE, 'readonly');
  const done = finished(tx);
  const count = await request(tx.objectStore(VERSIONS_STORE).count());
  await done;
  return count;
}

/** Delete the versions of every document; the documents stay as they are. */
export async function deleteAllVersions(db: IDBDatabase): Promise<void> {
  const tx = db.transaction(VERSIONS_STORE, 'readwrite');
  const done = finished(tx);
  tx.objectStore(VERSIONS_STORE).clear();
  await done;
}

/**
 * Decides after each save whether to keep the replaced row. The start of each document's current
 * 30 minutes is remembered, so other saves in that time cost one comparison. A failure is not
 * reported, because the document itself is saved; it waits for the next 30 minutes, so that full
 * storage is not written to again at every save.
 */
export function createVersionKeeper(deps: { database: () => IDBDatabase | undefined; allowed: () => boolean }) {
  const starts = new Map<string, number>();
  return {
    async afterSave(documentId: string, replaced: StoredDraft | undefined, now = Date.now()): Promise<void> {
      // A new document's first save replaces nothing; its next ones would keep only a few letters.
      if (!replaced) { starts.set(documentId, now); return; }
      const db = deps.database();
      if (!db || recent(starts.get(documentId), now) || replaced.private || !replaced.text.trim() || !deps.allowed()) return;
      starts.set(documentId, now);
      try {
        const start = await keepVersion(db, replaced, now, deps.allowed);
        if (start === undefined) starts.delete(documentId); else starts.set(documentId, start);
      } catch { /* The document is saved; only this version is missing. */ }
    },
  };
}
