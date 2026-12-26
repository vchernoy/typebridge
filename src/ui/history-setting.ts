/** Settings → Saving → Keep document history (#37), on the page that shows Settings. */
import { openDraftDatabase } from '../editor/indexeddb';
import { countVersions, deleteAllVersions, KEEP_HISTORY_KEY, keepHistory, setKeepHistory } from '../editor/versions';
import { askConfirmChoice } from './confirm-dialog';

async function withDatabase<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openDraftDatabase();
  try { return await run(db); } finally { db.close(); }
}

export function setupHistorySetting(): void {
  const checkbox = document.querySelector<HTMLInputElement>('#keep-history');
  if (!checkbox) return;
  checkbox.checked = keepHistory();
  const status = document.createElement('p'); status.setAttribute('role', 'status'); checkbox.closest('label')!.after(status);
  checkbox.addEventListener('change', () => { void (async () => {
    const on = checkbox.checked;
    try { setKeepHistory(on); }
    catch { checkbox.checked = keepHistory(); status.textContent = 'Could not save this preference.'; return; }
    status.textContent = on ? 'Document history is on.' : 'Document history is off.';
    if (on) return;
    try {
      if (!await withDatabase(countVersions)) return;
      if (!await askConfirmChoice({
        title: 'Delete existing history?',
        message: 'No new versions will be kept. Also delete the older versions of all documents that are already in this browser? This cannot be undone. The documents themselves stay as they are.',
        confirmLabel: 'Delete history', cancelLabel: 'Keep existing history', returnFocus: checkbox,
      })) { status.textContent = 'Document history is off. Existing versions were kept.'; return; }
      await withDatabase(deleteAllVersions);
      status.textContent = 'Document history is off and existing versions were deleted.';
    } catch { status.textContent = 'Document history is off, but existing versions could not be deleted. Close other TypeBridge tabs, turn it on and off again.'; }
  })(); });
  window.addEventListener('storage', event => {
    if (event.key === null || event.key === KEEP_HISTORY_KEY) checkbox.checked = keepHistory();
  });
}
