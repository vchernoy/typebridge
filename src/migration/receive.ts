/**
 * typebridge.net/migrate.html (#426): receives documents, received links and settings from the
 * old address, either from the old page that opened this tab (postMessage, accepted only from
 * that window and only from OLD_ORIGIN) or from a backup file. Everything is validated again and
 * added; nothing that is already here is overwritten.
 */
import { importRules, RULES_KEY } from '../core/custom-rules';
import { replayDocument } from '../editor/change-log';
import { commitDraft, deleteStoredDraft, listChanges, listStoredDrafts, openDraftDatabase } from '../editor/indexeddb';
import { AUTOSAVE_PREF_KEY } from '../editor/drafts';
import { listSharedItems, rememberShared, REMEMBER_SHARED_KEY } from '../editor/shared-library';
import { addSavedInputs, readSavedInputs } from './saved-inputs';
import { MOVE_DATA, MOVE_DONE, MOVE_READY, OLD_ORIGIN, MAX_BACKUP_BYTES, parseMoveData, type MoveData, type MoveSummary, type MovedInputs } from './move-format';

/** Identity for "already here": the source, its privacy and its saved input values (#427 review). */
const sameDocument = (doc: { title: string; text: string; format?: string; private?: boolean }, inputs: MovedInputs | undefined) =>
  JSON.stringify([doc.format ?? 'plain', doc.title, doc.text, doc.private === true, inputs ?? null]);

/** Add moved data to this address. Settings first, so privacy choices apply to what follows. */
export async function importMoveData(data: MoveData): Promise<MoveSummary> {
  const summary: MoveSummary = { documents: 0, skippedDocuments: 0, shared: 0, notRemembered: 0, settings: 0, failed: 0, inputConflicts: 0 };
  // An incoming "don't keep received links" choice that cannot be written here must not be
  // bypassed by remembering links anyway (#427 review).
  let linksBlocked = false;
  for (const [key, value] of Object.entries(data.settings)) {
    if (value === undefined) continue;
    let current: string | null = null;
    try { current = localStorage.getItem(key); } catch { /* unreadable: the write below decides */ }
    if (current !== null) continue; // Never override a choice made here.
    if (key === RULES_KEY) {
      try { importRules(value); } catch { continue; } // Rules this build would not load: keep the default.
    }
    try {
      localStorage.setItem(key, value);
      summary.settings++;
    } catch {
      summary.failed++; // Storage full or blocked: the move is not complete.
      if (value === 'off' && (key === AUTOSAVE_PREF_KEY || key === REMEMBER_SHARED_KEY)) linksBlocked = true;
    }
  }
  const db = await openDraftDatabase();
  try {
    const present = new Set<string>();
    for (const draft of await listStoredDrafts(db)) {
      // Compare with what the document is now: the stored row plus its change-log tail.
      const latest = replayDocument(draft.id, draft, draft.upTo ?? 0, await listChanges(db, draft.id));
      present.add(sameDocument({ ...latest, private: draft.private }, draft.private ? undefined : await readSavedInputs(db, 'editable:' + draft.id)));
    }
    for (const doc of data.documents) {
      const key = sameDocument(doc, doc.inputs);
      if (present.has(key)) { summary.skippedDocuments++; continue; }
      let saved = false;
      try {
        const result = await commitDraft(db, {
          id: crypto.randomUUID(), title: doc.title, text: doc.text, format: doc.format, updatedAt: doc.updatedAt,
          ...(doc.private ? { private: true } : {}),
        }, 0);
        saved = result.ok && (!doc.inputs || await addSavedInputs(db, 'editable:' + result.draft.id, doc.inputs) === 'added');
        if (result.ok && !saved) {
          // Its saved input values could not be written: take the new copy back out, so a retry
          // adds one complete document instead of leaving a calculator with defaults behind.
          await deleteStoredDraft(db, result.draft.id, result.draft.revision).catch(() => false);
        } else if (saved) present.add(key);
      } catch { /* counted below */ }
      if (saved) summary.documents++; else summary.failed++;
    }
    for (const item of data.shared) {
      if (linksBlocked) { summary.failed++; continue; }
      // The usual path: the payload is decoded again, limits apply, and "don't remember" is respected.
      let outcome: Awaited<ReturnType<typeof rememberShared>> | 'error';
      try { outcome = await rememberShared(item.payload, () => true, () => undefined); } catch { outcome = 'error'; }
      if (outcome === 'disabled') { summary.notRemembered++; continue; }
      if (outcome !== 'remembered') { summary.failed++; continue; }
      if (item.inputs) {
        const stored = (await listSharedItems(db)).find(row => row.payload === item.payload);
        const added = stored ? await addSavedInputs(db, 'shared:' + stored.id, item.inputs) : 'failed';
        if (added === 'failed') { summary.failed++; continue; }
        // The link was already here with its own saved values: keep those, and say so.
        if (added === 'conflict') summary.inputConflicts++;
      }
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
  if (summary.inputConflicts) parts.push(`${summary.inputConflicts} received ${summary.inputConflicts === 1 ? 'link keeps' : 'links keep'} the input values already saved here`);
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
