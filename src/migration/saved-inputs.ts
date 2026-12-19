/** Saved reader input values (reader-state sidecar `editable:<id>` or `shared:<id>`) for a move (#426). */
import { inspectInputs, inputRecord, type InputRecord } from '../editor/reader-values';
import type { MovedInputs } from './move-format';

export async function readSavedInputs(db: IDBDatabase, id: string): Promise<MovedInputs | undefined> {
  const raw = await new Promise<unknown>((resolve, reject) => {
    const request = db.transaction('readerStates').objectStore('readerStates').get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  // An empty snapshot is real state: the reader's "reset to the link's values" (#427 review).
  return inputRecord(raw, id)?.inputs;
}

// Record fields have no order. Preserve the order and duplicates in every array.
export function canonicalInputs(list: MovedInputs) {
  return JSON.stringify(Object.fromEntries(list), (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value);
}

export type AddInputs = 'added' | 'same' | 'conflict' | 'failed';

/**
 * Write a sidecar where none exists. An existing one is never overwritten: 'same' when it holds
 * these values, 'conflict' when it holds others; 'failed' when nothing could be saved.
 */
export async function addSavedInputs(db: IDBDatabase, id: string, inputs: MovedInputs): Promise<AddInputs> {
  const checked = inspectInputs(inputs);
  if (!checked.ok) return 'failed';
  const row: InputRecord = { id, version: checked.version, revision: 1, inputs: [...checked.inputs] };
  if (!inputRecord(row, id)) return 'failed';
  return new Promise<AddInputs>(resolve => {
    let outcome: AddInputs = 'added';
    try {
      const tx = db.transaction('readerStates', 'readwrite');
      const store = tx.objectStore('readerStates');
      const existing = store.get(id);
      existing.onsuccess = () => {
        if (existing.result === undefined) { store.add(row); return; }
        const current = inputRecord(existing.result, id);
        outcome = current && canonicalInputs(current.inputs) === canonicalInputs(row.inputs) ? 'same' : 'conflict';
      };
      tx.oncomplete = () => resolve(outcome);
      tx.onabort = tx.onerror = () => resolve('failed');
    } catch { resolve('failed'); }
  });
}
