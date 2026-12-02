/**
 * typebridge.net/migrate.html (#426): receives documents, received links and settings from the
 * old address, either from the old page that opened this tab (postMessage, accepted only from
 * that window and only from OLD_ORIGIN) or from a backup file. Everything is validated again and
 * added; nothing that is already here is overwritten.
 */
import { importRules, RULES_KEY } from '../core/custom-rules';
import { commitDraft, listStoredDrafts, openDraftDatabase } from '../editor/indexeddb';
import { rememberShared } from '../editor/shared-library';
import { MOVE_DATA, MOVE_DONE, MOVE_READY, OLD_ORIGIN, parseMoveData, type MoveData, type MoveSummary } from './move-format';

const sameDocument = (doc: { title: string; text: string; format?: string }) => `${doc.format ?? 'plain'}\u0000${doc.title}\u0000${doc.text}`;

/** Add moved data to this address. Settings first, so privacy choices apply to what follows. */
export async function importMoveData(data: MoveData): Promise<MoveSummary> {
  let settings = 0;
  for (const [key, value] of Object.entries(data.settings)) {
    try {
      if (value === undefined || localStorage.getItem(key) !== null) continue; // Never override a choice made here.
      if (key === RULES_KEY) importRules(value); // Throws for rules this build would not load.
      localStorage.setItem(key, value);
      settings++;
    } catch { /* invalid or storage blocked: keep this address's default */ }
  }
  let documents = 0;
  let skippedDocuments = 0;
  const db = await openDraftDatabase();
  try {
    const present = new Set((await listStoredDrafts(db)).map(sameDocument));
    for (const doc of data.documents) {
      if (present.has(sameDocument(doc))) { skippedDocuments++; continue; }
      const result = await commitDraft(db, {
        id: crypto.randomUUID(), title: doc.title, text: doc.text, format: doc.format, updatedAt: doc.updatedAt,
        ...(doc.private ? { private: true } : {}),
      }, 0);
      if (result.ok) { documents++; present.add(sameDocument(doc)); }
    }
  } finally { db.close(); }
  let shared = 0;
  for (const payload of data.shared) {
    // The usual path: the payload is decoded again, limits apply, and "don't remember" is respected.
    try { if (await rememberShared(payload, () => true, () => undefined) === 'remembered') shared++; } catch { /* skip */ }
  }
  return { documents, skippedDocuments, shared, settings };
}

function describe(summary: MoveSummary): string {
  const parts = [`${summary.documents} ${summary.documents === 1 ? 'document' : 'documents'} added`];
  if (summary.skippedDocuments) parts.push(`${summary.skippedDocuments} already here`);
  if (summary.shared) parts.push(`${summary.shared} received ${summary.shared === 1 ? 'link' : 'links'}`);
  if (summary.settings) parts.push(`${summary.settings} ${summary.settings === 1 ? 'setting' : 'settings'}`);
  return parts.join(', ') + '.';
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
    if (file.size > 60 * 1024 * 1024) { status.textContent = 'This file is too large to be a TypeBridge backup.'; return; }
    let value: unknown;
    try { value = JSON.parse(await file.text()); } catch { status.textContent = 'This file is not a TypeBridge backup.'; return; }
    await run(value);
  });
}

if (typeof document !== 'undefined' && document.getElementById('move-status')) setup();
