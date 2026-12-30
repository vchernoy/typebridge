/**
 * The newest revision of each account document this device has seen (#446), so a server or a
 * restored database that answers with an older copy, or with one deleted here, is noticed. It
 * only warns: the person may open the older copy, say after restoring the account from a backup.
 *
 * A mark moves only on a revision whose ciphertext this device decrypted or sealed itself, never
 * on a number the server merely named. It cannot tell that a document was left out of the list,
 * or anything on a device that never saw the newer revision. Two windows writing at once can
 * leave a mark slightly low, which only weakens the check.
 */
import { keyLineage } from './key-lineage';
import { readRecords, writeRecords, type RecordStorage } from './device-records';

export const ACCOUNT_SEEN_STORAGE = 'typebridge.accountSeen.v1';

/** `deleted`: this device deleted the document at `revision` or found it deleted there. */
type Mark = { revision: number; deleted?: true };
export type Marks = Record<string, Mark>;

/** Why a copy is out of date: this device saw revision `seen`, or deleted the document there. */
export type Stale = { seen: number; deleted?: true };

/** The newest revision `mark` stands for, 0 when there is none. */
export function newestSeen(mark: Mark | undefined): number {
  return typeof mark?.revision === 'number' ? mark.revision : 0;
}

/** Whether `revision` is out of date for a device that has `mark`. */
export function staleAt(mark: Mark | undefined, revision: number): Stale | undefined {
  const seen = newestSeen(mark);
  // A document made again continues above the revision it was deleted at.
  if (mark?.deleted ? revision > seen : revision >= seen) return undefined;
  return { seen, ...(mark?.deleted ? { deleted: true as const } : {}) };
}

export function seenRevisions(storage: () => RecordStorage) {
  // Marks that could not be stored (storage full or blocked) last for this page.
  let unstored: Record<string, Marks> = {};
  const load = (): Record<string, Marks> => {
    const all = readRecords<Mark>(storage, ACCOUNT_SEEN_STORAGE);
    for (const [key, marks] of Object.entries(unstored)) all[key] = { ...all[key], ...marks };
    return all;
  };
  // Per account, not per master key: a rotation keeps them (#447).
  const set = (keyId: string, changes: Marks) => {
    const key = keyLineage(keyId);
    const all = load();
    all[key] = { ...all[key], ...changes };
    if (writeRecords(storage, ACCOUNT_SEEN_STORAGE, all)) unstored = {};
    else unstored = { ...unstored, [key]: { ...unstored[key], ...changes } };
  };
  const marks = (keyId: string): Marks => load()[keyLineage(keyId)] ?? {};

  return {
    /**
     * The marks of one account. Read them before a request and compare its answer with those: a
     * save that finished in another window meanwhile does not make the answer out of date.
     */
    marks,

    /** Remembers decrypted or saved documents that are newer than what this device saw. */
    saw(key: string, docs: { id: string; revision: number }[]): void {
      const known = marks(key);
      const newer = docs.filter(({ id, revision }) => Number.isSafeInteger(revision) && revision > newestSeen(known[id]));
      if (newer.length > 0) set(key, Object.fromEntries(newer.map(({ id, revision }) => [id, { revision }])));
    },

    /** The person chose this revision, older or not: from now on it is the one to compare with. */
    accept: (key: string, id: string, revision: number): void => set(key, { [id]: { revision } }),

    /**
     * The document was deleted at `revision`, which is below the newest seen when a restored older
     * copy was deleted. `before` holds the marks read before the request: a newer one since then
     * means that the document was made again meanwhile.
     */
    deleted(key: string, id: string, revision: number, before: Marks): void {
      if (newestSeen(marks(key)[id]) > newestSeen(before[id])) return;
      set(key, { [id]: { revision, deleted: true } });
    },
  };
}
