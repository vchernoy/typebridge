/** Collect the existing migration snapshot without starting a page or navigating.
 * Recovery rules still assume the old origin has no live editor owner; in-app backup needs its own review. */
import { replayDocument } from '../editor/change-log';
import { listChanges, listStoredDrafts, openDraftDatabase } from '../editor/indexeddb';
import { listRecovery } from '../editor/recovery';
import { parsePendingDraft } from '../view/reload-backup';
import { readSavedInputs } from './saved-inputs';
import { listSharedItems } from '../editor/shared-library';
import { UNTITLED_TITLE } from '../editor/drafts';
import { MOVE_FORMAT, MOVE_VERSION, MOVED_SETTINGS, type MoveData, type MovedDocument } from './move-format';


/** Reload backups: `typebridge.pendingDraft.v1`, `…paneB.v1`, each optionally `::<window>`. */
const PENDING_PREFIX = 'typebridge.pendingDraft.';

async function databaseExists(): Promise<boolean> {
  // Opening a missing database would create an empty one; check first where browsers can.
  if (typeof indexedDB === 'undefined') return false;
  if (typeof indexedDB.databases !== 'function') return true;
  try { return (await indexedDB.databases()).some(db => db.name === 'typebridge'); } catch { return true; }
}

/**
 * Everything this address holds that typebridge.net should get. `unreadable` is set when the
 * database could not be read (an old editor tab blocking it, say): browser backups are still
 * collected, but the collection is not complete and the page must say so.
 */
export async function collectMoveData(): Promise<{ data: MoveData; unreadable: boolean }> {
  let unreadable = false;
  const documents: MovedDocument[] = [];
  const shared: MoveData['shared'] = [];
  // The latest text of each stored document, to tell which backups add something.
  const latestById = new Map<string, { title: string; text: string; format: string; private: boolean }>();
  try {
    if (await databaseExists()) {
      const db = await openDraftDatabase();
      try {
        const drafts = await listStoredDrafts(db);
        for (const draft of drafts) {
          // The newest text: the stored row plus any change-log tail a closed window did not save.
          const latest = replayDocument(draft.id, draft, draft.upTo ?? 0, await listChanges(db, draft.id));
          latestById.set(draft.id, { title: latest.title, text: latest.text, format: latest.format, private: draft.private === true });
          if (!latest.text && (!latest.title || latest.title === UNTITLED_TITLE)) continue;
          const inputs = draft.private ? undefined : await readSavedInputs(db, 'editable:' + draft.id);
          documents.push({ title: latest.title || UNTITLED_TITLE, text: latest.text, format: latest.format, private: draft.private === true, updatedAt: draft.updatedAt, ...(inputs ? { inputs } : {}) });
        }
        for (const item of await listSharedItems(db)) {
          const inputs = await readSavedInputs(db, 'shared:' + item.id);
          shared.push({ payload: item.payload, ...(inputs ? { inputs } : {}) });
        }
      } finally { db.close(); }
    }
  } catch {
    // Count nothing from the database as read; the browser backups below are still collected,
    // and the page explains instead of forwarding (#427 review).
    unreadable = true;
    documents.length = 0;
    shared.length = 0;
    latestById.clear();
  }
  // Read even when there is no database: a first save that failed leaves only these (#427 review).
  // Unsaved edits that reached only browser backups: emergency journals in localStorage
  // (#254) and this tab's reload backups in sessionStorage (a tab of the old editor that
  // reloaded onto this page). The old address now serves only the redirect page, so no editor
  // tab can still own them. A backup the stored document (or its recovered copy) already
  // matches adds nothing; any other moves as a recovered copy, never over the document.
  type Backup = { documentId: string; token?: string; title: string; text: string; format: 'plain' | 'markdown'; timestamp: number };
  const backups: Backup[] = [];
  try {
    for (const item of listRecovery(localStorage)) backups.push({ documentId: item.documentId, token: item.token, title: item.title, text: item.text, format: item.format ?? 'plain', timestamp: item.timestamp });
  } catch { /* storage blocked */ }
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(PENDING_PREFIX)) continue;
      const pending = parsePendingDraft(sessionStorage.getItem(key));
      if (pending) backups.push({ documentId: pending.id, title: pending.title, text: pending.text, format: pending.format ?? 'plain', timestamp: pending.updatedAt });
    }
  } catch { /* storage blocked */ }
  const seen = new Set<string>();
  for (const item of backups) {
    const same = (doc: { title: string; text: string; format: string } | undefined, title: string) => !!doc && doc.title === title && doc.text === item.text && doc.format === item.format;
    const original = latestById.get(item.documentId);
    if (same(original, item.title) || (item.token && same(latestById.get('recovery-' + item.token), item.title + ' (recovered)'))) continue;
    if (!item.text && (!item.title || item.title === UNTITLED_TITLE)) continue;
    const key = JSON.stringify([item.title, item.text, item.format]);
    if (seen.has(key)) continue; // The same unsaved text in a journal and a reload backup.
    seen.add(key);
    documents.push({ title: (item.title || UNTITLED_TITLE) + ' (recovered)', text: item.text, format: item.format, private: original?.private === true, updatedAt: item.timestamp > 0 ? item.timestamp : Date.now() });
  }
  const settings: MoveData['settings'] = {};
  for (const key of MOVED_SETTINGS) {
    try {
      const value = localStorage.getItem(key);
      if (value !== null) settings[key] = value;
    } catch { /* storage blocked */ }
  }
  return { data: { format: MOVE_FORMAT, version: MOVE_VERSION, documents, shared, settings }, unreadable };
}
