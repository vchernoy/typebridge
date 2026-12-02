/**
 * typebridge.net/migrate.html (#426): receives documents, received links and settings from the
 * old address, either from the old page that opened this tab (postMessage, accepted only from
 * that window and only from OLD_ORIGIN) or from a backup file. Everything is validated again and
 * added; nothing that is already here is overwritten.
 */
import { importRules, RULES_KEY } from '../core/custom-rules';
import { commitDraft, listStoredDrafts, openDraftDatabase } from '../editor/indexeddb';
import { inputRecord, type InputRecord } from '../editor/numeric-inputs';
import { listSharedItems, rememberShared } from '../editor/shared-library';
import { MOVE_DATA, MOVE_DONE, MOVE_READY, OLD_ORIGIN, MAX_BACKUP_BYTES, parseMoveData, type MoveData, type MoveSummary, type MovedInputs } from './move-format';

const sameDocument = (doc: { title: string; text: string; format?: string }) => `${doc.format ?? 'plain'}\u0000${doc.title}\u0000${doc.text}`;

/** Write a reader-state sidecar unless one is already there; false when it could not be saved. */
async function addInputs(db: IDBDatabase, id: string, inputs: MovedInputs): Promise<boolean> {
  const row: InputRecord = { id, version: 1, revision: 1, inputs };
  if (!inputRecord(row, id)) return false;
  return new Promise<boolean>(resolve => {
    try {
      const tx = db.transaction('readerStates', 'readwrite');
      const store = tx.objectStore('readerStates');
      const existing = store.getKey(id);
      existing.onsuccess = () => { if (existing.result === undefined) store.add(row); };
      tx.oncomplete = () => resolve(true);
      tx.onabort = tx.onerror = () => resolve(false);
    } catch { resolve(false); }
  });
}

/** Add moved data to this address. Settings first, so privacy choices apply to what follows. */
export async function importMoveData(data: MoveData): Promise<MoveSummary> {
  const summary: MoveSummary = { documents: 0, skippedDocuments: 0, shared: 0, notRemembered: 0, settings: 0, failed: 0 };
  for (const [key, value] of Object.entries(data.settings)) {
    try {
      if (value === undefined || localStorage.getItem(key) !== null) continue; // Never override a choice made here.
      if (key === RULES_KEY) importRules(value); // Throws for rules this build would not load.
      localStorage.setItem(key, value);
      summary.settings++;
    } catch { /* invalid or storage blocked: keep this address's default */ }
  }
  const db = await openDraftDatabase();
  try {
    const present = new Map((await listStoredDrafts(db)).map(draft => [sameDocument(draft), draft]));
    for (const doc of data.documents) {
      const here = present.get(sameDocument(doc));
      if (here) {
        // Already here (an earlier move): still bring saved input values it lacks.
        if (doc.inputs && !here.private && !await addInputs(db, 'editable:' + here.id, doc.inputs)) summary.failed++;
        else summary.skippedDocuments++;
        continue;
      }
      let saved = false;
      try {
        const result = await commitDraft(db, {
          id: crypto.randomUUID(), title: doc.title, text: doc.text, format: doc.format, updatedAt: doc.updatedAt,
          ...(doc.private ? { private: true } : {}),
        }, 0);
        // A document whose saved input values are lost is not moved yet.
        saved = result.ok && (!doc.inputs || await addInputs(db, 'editable:' + result.draft.id, doc.inputs));
        if (result.ok) present.set(sameDocument(doc), result.draft);
      } catch { /* counted below */ }
      if (saved) summary.documents++; else summary.failed++;
    }
    for (const item of data.shared) {
      // The usual path: the payload is decoded again, limits apply, and "don't remember" is respected.
      let outcome: Awaited<ReturnType<typeof rememberShared>> | 'error';
      try { outcome = await rememberShared(item.payload, () => true, () => undefined); } catch { outcome = 'error'; }
      if (outcome === 'disabled') { summary.notRemembered++; continue; }
      if (outcome !== 'remembered') { summary.failed++; continue; }
      const stored = item.inputs ? (await listSharedItems(db)).find(row => row.payload === item.payload) : undefined;
      if (item.inputs && !(stored && await addInputs(db, 'shared:' + stored.id, item.inputs))) { summary.failed++; continue; }
      summary.shared++;
    }
  } finally { db.close(); }
  return summary;
}

function describe(summary: MoveSummary): string {
  const parts = [`${summary.documents} ${summary.documents === 1 ? 'document' : 'documents'} added`];
  if (summary.skippedDocuments) parts.push(`${summary.skippedDocuments} already here`);
  if (summary.shared) parts.push(`${summary.shared} received ${summary.shared === 1 ? 'link' : 'links'}`);
  if (summary.settings) parts.push(`${summary.settings} ${summary.settings === 1 ? 'setting' : 'settings'}`);
  if (summary.notRemembered) parts.push(`${summary.notRemembered} received ${summary.notRemembered === 1 ? 'link' : 'links'} not kept (this browser is set not to remember received links)`);
  const text = parts.join(', ') + '.';
  return summary.failed ? `${text} ${summary.failed} could not be saved here; they stay on the old address.` : text;
}

function setup(): void {
  const status = document.getElementById('move-status')!;
  const open = document.getElementById('move-open') as HTMLAnchorElement;
  const fileInput = document.getElementById('move-file') as HTMLInputElement;
  let busy = false;
  const run = async (value: unknown, reply?: (message: unknown) => void): Promise<void> => {
    if (busy) return;
    const parsed = parseMoveData(value);
    if (!parsed.ok) {
      status.textContent = parsed.reason;
      reply?.({ type: MOVE_DONE, reason: parsed.reason });
      return;
    }
    busy = true;
    status.textContent = 'Adding your documents…';
    try {
      const summary = await importMoveData(parsed.data);
      status.textContent = describe(summary);
      open.hidden = false;
      reply?.({ type: MOVE_DONE, summary });
    } catch {
      const reason = 'This browser could not save the documents here.';
      status.textContent = reason + ' Nothing was removed on the old address.';
      reply?.({ type: MOVE_DONE, reason });
    } finally { busy = false; }
  };

  const opener = window.opener as Window | null;
  if (opener) {
    window.addEventListener('message', event => {
      // Only the old TypeBridge page that opened this tab may hand over data.
      if (event.origin !== OLD_ORIGIN || event.source !== opener) return;
      const message = event.data as { type?: string; data?: unknown } | null;
      if (message?.type !== MOVE_DATA) return;
      void run(message.data, reply => opener.postMessage(reply, OLD_ORIGIN));
    });
    status.textContent = 'Waiting for the old address…';
    try { opener.postMessage({ type: MOVE_READY }, OLD_ORIGIN); } catch { /* the opener is gone; use a backup file */ }
  }
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    if (file.size > MAX_BACKUP_BYTES) { status.textContent = 'This file is too large to be a TypeBridge backup.'; return; }
    let value: unknown;
    try { value = JSON.parse(await file.text()); } catch { status.textContent = 'This file is not a TypeBridge backup.'; return; }
    await run(value);
  });
}

if (typeof document !== 'undefined' && document.getElementById('move-status')) setup();
