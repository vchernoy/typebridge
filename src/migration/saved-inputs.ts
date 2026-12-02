/** Saved numeric input values (reader-state sidecar `editable:<id>` or `shared:<id>`) for a move (#426). */
import { inputRecord, type InputRecord } from '../editor/numeric-inputs';
import type { MovedInputs } from './move-format';

export async function readSavedInputs(db: IDBDatabase, id: string): Promise<MovedInputs | undefined> {
  const raw = await new Promise<unknown>((resolve, reject) => {
    const request = db.transaction('readerStates').objectStore('readerStates').get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const record = inputRecord(raw, id);
  return record?.inputs.length ? record.inputs : undefined;
}

/** Write a sidecar unless one is already there; false when it could not be saved. */
export async function addSavedInputs(db: IDBDatabase, id: string, inputs: MovedInputs): Promise<boolean> {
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
