/**
 * Small per-account records this browser keeps in localStorage beside its documents, as
 * `account key id → id → record`. They hold ids and numbers only, never titles or text.
 */
export type RecordStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Reads the records under `name`, or none when they are missing, damaged or blocked. */
export function readRecords<T>(storage: () => RecordStorage, name: string): Record<string, Record<string, T>> {
  try {
    const parsed: unknown = JSON.parse(storage().getItem(name) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, Record<string, T>>) : {};
  } catch {
    return {};
  }
}

/** Writes them back; false when storage is full or blocked. */
export function writeRecords<T>(storage: () => RecordStorage, name: string, records: Record<string, Record<string, T>>): boolean {
  try {
    storage().setItem(name, JSON.stringify(records));
    return true;
  } catch {
    return false;
  }
}
