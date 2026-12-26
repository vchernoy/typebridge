/**
 * Runs on the OLD address (typebridge.vchernoy.xyz), loaded by the redirect page of
 * vchernoy/typebridge-redirect as one classic script (#426). It reads this address's documents,
 * received links and settings with the app's own storage code, offers them as a backup file to
 * restore on typebridge.net/migrate.html (nothing is uploaded), and forwards.
 */
import { replayDocument } from '../editor/change-log';
import { listChanges, listStoredDrafts, openDraftDatabase } from '../editor/indexeddb';
import { listRecovery } from '../editor/recovery';
import { parsePendingDraft } from '../view/reload-backup';
import { readSavedInputs } from './saved-inputs';
import { listSharedItems } from '../editor/shared-library';
import { UNTITLED_TITLE } from '../editor/drafts';
import { MOVE_FORMAT, MOVE_VERSION, MOVED_SETTINGS, NEW_SITE, type MoveData, type MovedDocument } from './move-format';

type PageConfig = { site?: string; target?: string; go?: () => void; started?: boolean };
const config: PageConfig = (window as unknown as { TYPEBRIDGE_MIGRATION?: PageConfig }).TYPEBRIDGE_MIGRATION ?? {};
const site = config.site ?? NEW_SITE;
/** Reload backups: `typebridge.pendingDraft.v1`, `…paneB.v1`, each optionally `::<window>`. */
const PENDING_PREFIX = 'typebridge.pendingDraft.';
const forward = config.go ?? (() => location.replace(site + location.pathname + location.search + location.hash));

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

function plural(n: number, one: string, many: string): string { return `${n} ${n === 1 ? one : many}`; }

function downloadBackup(data: MoveData): void {
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `typebridge-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

function button(label: string, primary = false): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.style.cssText = `font:inherit;padding:10px 16px;margin:4px 8px 4px 0;border-radius:8px;cursor:pointer;${primary ? 'background:#3153e9;color:#fff;border:1px solid #3153e9' : 'background:transparent;color:inherit;border:1px solid currentColor'}`;
  return element;
}

async function start(): Promise<void> {
  let collected: Awaited<ReturnType<typeof collectMoveData>>;
  try { collected = await collectMoveData(); } catch { collected = { data: { format: MOVE_FORMAT, version: MOVE_VERSION, documents: [], shared: [], settings: {} }, unreadable: true }; }
  const { data, unreadable } = collected;
  if (!unreadable && !data.documents.length && !data.shared.length) {
    // Nothing worth a question; settings alone are not, and the new site has its own defaults.
    forward();
    return;
  }
  config.started = true;
  const main = document.getElementById('typebridge-migration') ?? document.body.appendChild(document.createElement('main'));
  main.replaceChildren();
  const heading = document.createElement('h1');
  heading.textContent = 'TypeBridge has moved to typebridge.net';
  const what = [data.documents.length ? plural(data.documents.length, 'document', 'documents') : '', data.shared.length ? plural(data.shared.length, 'received link', 'received links') : ''].filter(Boolean).join(' and ');
  const intro = document.createElement('p');
  const unreadNote = document.createElement('p');
  if (unreadable) {
    // Never forward past data that may still be here: explain, and let the person retry.
    unreadNote.textContent = 'Some of what this browser saved on the old address could not be read just now. Close any other TypeBridge tabs on the old address, then try again.' + (what ? ` Meanwhile you can back up what could be read (${what}).` : '');
  }
  if (what) {
    const restore = document.createElement('a');
    restore.href = site + '/migrate.html';
    restore.textContent = 'typebridge.net/migrate.html';
    intro.append(`This browser has ${what} saved on the old address. Browsers keep them separately for each address, so typebridge.net cannot see them. To bring them over, download a backup and restore the file on `, restore, '. Nothing is uploaded, and nothing is removed here.');
  }
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const backupButton = button('Download a backup', true);
  const skipButton = button('Continue to typebridge.net');
  const retryButton = button('Try again', !what);
  retryButton.addEventListener('click', () => location.reload());
  backupButton.addEventListener('click', () => { downloadBackup(data); status.textContent = 'Backup downloaded. Restore the file on typebridge.net/migrate.html.'; });
  skipButton.addEventListener('click', forward);
  if (unreadable && !what) main.append(heading, unreadNote, retryButton, skipButton, status);
  else main.append(heading, ...(unreadable ? [unreadNote] : []), intro, backupButton, ...(unreadable ? [retryButton] : []), skipButton, status);
  (unreadable && !what ? retryButton : backupButton).focus();
}

void start();
