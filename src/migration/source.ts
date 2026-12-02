/**
 * Runs on the OLD address (typebridge.vchernoy.xyz), loaded by the redirect page of
 * vchernoy/typebridge-redirect as one classic script (#426). It reads this address's documents,
 * received links and settings with the app's own storage code, offers to move them to
 * typebridge.net (browser to browser through postMessage; nothing is uploaded), and forwards.
 */
import { replayDocument } from '../editor/change-log';
import { listChanges, listStoredDrafts, openDraftDatabase } from '../editor/indexeddb';
import { inputRecord } from '../editor/numeric-inputs';
import { listSharedItems } from '../editor/shared-library';
import { UNTITLED_TITLE } from '../editor/drafts';
import { MOVE_DATA, MOVE_DONE, MOVE_FORMAT, MOVE_READY, MOVE_VERSION, MOVED_KEY, MOVED_SETTINGS, NEW_SITE, type MoveData, type MoveSummary, type MovedDocument, type MovedInputs } from './move-format';

type PageConfig = { site?: string; target?: string; go?: () => void; started?: boolean };
const config: PageConfig = (window as unknown as { TYPEBRIDGE_MIGRATION?: PageConfig }).TYPEBRIDGE_MIGRATION ?? {};
const site = config.site ?? NEW_SITE;
const forward = config.go ?? (() => location.replace(site + location.pathname + location.search + location.hash));

async function databaseExists(): Promise<boolean> {
  // Opening a missing database would create an empty one; check first where browsers can.
  if (typeof indexedDB === 'undefined') return false;
  if (typeof indexedDB.databases !== 'function') return true;
  try { return (await indexedDB.databases()).some(db => db.name === 'typebridge'); } catch { return true; }
}

/** Saved numeric input values (reader-state sidecar `editable:<id>` or `shared:<id>`), if any. */
async function savedInputs(db: IDBDatabase, id: string): Promise<MovedInputs | undefined> {
  const raw = await new Promise<unknown>((resolve, reject) => {
    const request = db.transaction('readerStates').objectStore('readerStates').get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const record = inputRecord(raw, id);
  return record?.inputs.length ? record.inputs : undefined;
}

/** Everything this address holds that typebridge.net should get. */
export async function collectMoveData(): Promise<MoveData> {
  const documents: MovedDocument[] = [];
  const shared: MoveData['shared'] = [];
  if (await databaseExists()) {
    const db = await openDraftDatabase();
    try {
      for (const draft of await listStoredDrafts(db)) {
        // The newest text: the stored row plus any change-log tail a closed window did not save.
        const latest = replayDocument(draft.id, draft, draft.upTo ?? 0, await listChanges(db, draft.id));
        if (!latest.text && (!latest.title || latest.title === UNTITLED_TITLE)) continue;
        const inputs = draft.private ? undefined : await savedInputs(db, 'editable:' + draft.id);
        documents.push({ title: latest.title || UNTITLED_TITLE, text: latest.text, format: latest.format, private: draft.private === true, updatedAt: draft.updatedAt, ...(inputs ? { inputs } : {}) });
      }
      for (const item of await listSharedItems(db)) {
        const inputs = await savedInputs(db, 'shared:' + item.id);
        shared.push({ payload: item.payload, ...(inputs ? { inputs } : {}) });
      }
    } finally { db.close(); }
  }
  const settings: MoveData['settings'] = {};
  for (const key of MOVED_SETTINGS) {
    try {
      const value = localStorage.getItem(key);
      if (value !== null) settings[key] = value;
    } catch { /* storage blocked */ }
  }
  return { format: MOVE_FORMAT, version: MOVE_VERSION, documents, shared, settings };
}

function plural(n: number, one: string, many: string): string { return `${n} ${n === 1 ? one : many}`; }

function markMoved(): void {
  try { localStorage.setItem(MOVED_KEY, new Date().toISOString()); } catch { /* the page offers again next time */ }
}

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

/** Open typebridge.net/migrate.html and hand it the data once it says it is ready. */
function move(data: MoveData, status: HTMLElement, onDone: (summary: MoveSummary) => void): void {
  const receiver = window.open(site + '/migrate.html', 'typebridge-move');
  if (!receiver) {
    status.textContent = 'The browser blocked the new tab. Allow pop-ups for this page and try again, or download a backup and open it on typebridge.net/migrate.html.';
    return;
  }
  status.textContent = 'Moving…';
  const siteOrigin = new URL(site).origin;
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== siteOrigin || event.source !== receiver) return;
    const message = event.data as { type?: string; summary?: MoveSummary; reason?: string } | null;
    if (message?.type === MOVE_READY) receiver.postMessage({ type: MOVE_DATA, data }, siteOrigin);
    else if (message?.type === MOVE_DONE) {
      window.removeEventListener('message', onMessage);
      if (message.summary) onDone(message.summary);
      else status.textContent = `The move did not finish: ${message.reason ?? 'unknown reason'}. Nothing was removed here.`;
    }
  };
  window.addEventListener('message', onMessage);
}

function button(label: string, primary = false): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.style.cssText = `font:inherit;padding:10px 16px;margin:4px 8px 4px 0;border-radius:8px;cursor:pointer;${primary ? 'background:#3153e9;color:#fff;border:1px solid #3153e9' : 'background:transparent;color:inherit;border:1px solid currentColor'}`;
  return element;
}

async function start(): Promise<void> {
  let data: MoveData;
  try { data = await collectMoveData(); } catch { forward(); return; }
  if (!data.documents.length && !data.shared.length) {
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
  intro.textContent = `This browser has ${what} saved on the old address. Browsers keep them separately for each address, so typebridge.net cannot see them until you move them. They go straight from this browser to the new site: nothing is uploaded, and nothing is removed here.`;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const moveButton = button('Move to typebridge.net', true);
  const backupButton = button('Download a backup');
  const skipButton = button('Continue without moving');
  moveButton.addEventListener('click', () => move(data, status, summary => {
    const parts = [plural(summary.documents, 'document', 'documents') + ' moved'];
    if (summary.skippedDocuments) parts.push(plural(summary.skippedDocuments, 'document was', 'documents were') + ' already there');
    if (summary.shared) parts.push(plural(summary.shared, 'received link', 'received links'));
    if (summary.notRemembered) parts.push(plural(summary.notRemembered, 'received link was', 'received links were') + ' not kept because typebridge.net is set not to remember received links');
    if (summary.failed) {
      // Incomplete: keep offering the move here, so nothing is left behind silently.
      status.textContent = `${parts.join(', ')}. ${plural(summary.failed, 'item', 'items')} could not be saved on typebridge.net and ${summary.failed === 1 ? 'stays' : 'stay'} here. Free some space there and move again, or download a backup.`;
      return;
    }
    markMoved();
    status.textContent = parts.join(', ') + '. Opening typebridge.net…';
    setTimeout(forward, 1500);
  }));
  backupButton.addEventListener('click', () => { downloadBackup(data); status.textContent = 'Backup downloaded. Open it on typebridge.net/migrate.html to restore it.'; });
  skipButton.addEventListener('click', forward);
  main.append(heading, intro, moveButton, backupButton, skipButton, status);
  moveButton.focus();
}

void start();
