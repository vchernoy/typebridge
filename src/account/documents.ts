/**
 * Saving one document to the account and opening one from it (#435). The page that owns the
 * account (the host page, or the single editor) runs these; editor windows call them through
 * the host. Results are plain data, not class instances, because an editor window is another
 * JavaScript realm where `instanceof` against the host's classes does not work.
 *
 * Each browser remembers which account document a local document was saved as, and at which
 * revision (`typebridge.accountLinks.v1`, per account key). A save writes on top of that
 * revision, so a newer save from another device is reported as a conflict, never overwritten
 * silently. Deleting an account document keeps the local ones and their links, marked, so the
 * next save asks before it puts the document back (#593). It also remembers the newest revision
 * it has seen of each account document, to say when the account returns an older one (#446).
 * A link also keeps the fingerprint of the exact stored revision, when the server gives one, and
 * a save names it: after a database restore a save from a discarded history is a conflict on
 * every device, even once the revision number has caught up again (#662).
 * Nothing here runs unless the person chooses Save to account or Open from account.
 */
import type { Account } from './account';
import { AccountError, ConflictError } from './client';
import { WrongKeyError } from './keys';
import { readRecords, writeRecords, type RecordStorage } from './device-records';
import { newestSeen, seenRevisions, staleAt, type Marks, type Stale } from './seen';
import { keyLineage } from './key-lineage';
import { decryptStoredDocument, deleteStoredDocument, listDocuments, saveDocumentFenced } from './session';

export const ACCOUNT_LINKS_STORAGE = 'typebridge.accountLinks.v1';

export interface AccountDocumentContent {
  title: string;
  text: string;
  format: 'plain' | 'markdown';
}

export type SaveResult =
  | { ok: true; revision: number }
  | { ok: false; reason: 'locked' }
  /**
   * The account copy moved on (`current`) or was deleted (`current` null) since this device's
   * last save. `keyId` names the account it happened in, for a deliberate replace. `seen` is set
   * when the account copy is not newer but older than revision `seen`, which this device saw.
   */
  | { ok: false; reason: 'conflict'; current: number | null; deletedRevision?: number; seen?: number; keyId: string }
  | { ok: false; reason: 'quota'; usedBytes: number | null; quotaBytes: number | null }
  | { ok: false; reason: 'too_large' }
  /** The account has as many documents as it may; those already in it can still be saved. */
  | { ok: false; reason: 'document_limit'; documentLimit: number | null; deletedIncluded?: true }
  | { ok: false; reason: 'rate_limited' }
  | { ok: false; reason: 'failed'; status: number | null };

/**
 * `keyId` names the account that was listed; pass it back to `delete`. `stale` marks a document
 * the account returned older than this device saw it, or after this device deleted it.
 */
export type ListResult =
  | { ok: true; keyId: string; docs: { id: string; title: string; revision: number; updatedAt: number; size: number; stale?: Stale }[]; usedBytes: number; quotaBytes: number | null; liveShareAvailable?: true }
  | { ok: false; reason: 'locked' | 'rate_limited' | 'failed' };

/** `keyId` names the account the document came from; pass it back to `link`. `stale` as in a list: ask before using it. */
export type OpenResult =
  | { ok: true; id: string; revision: number; keyId: string; content: AccountDocumentContent; stale?: Stale } | { ok: false; reason: 'locked' | 'missing' | 'unreadable' | 'rate_limited' | 'failed' };

/** `conflict`: another device saved it since `revision`. `missing`: it was already deleted. */
export type DeleteResult = { ok: true } | { ok: false; reason: 'locked' | 'conflict' | 'missing' | 'rate_limited' | 'failed' };

/** What editor windows call. Every method resolves; none throws. */
export interface AccountDocumentsApi {
  /** Whether the account is unlocked on the owning page. */
  ready(): boolean;
  /** The revision this browser last saved or opened for `localId`, or null if never. */
  linked(localId: string): { accountId: string; revision: number } | null;
  /**
   * Saves on top of the linked revision, or on top of `base` when the person chose to replace
   * after a conflict. A `base` from another account (the page switched since) is refused as locked.
   * A deleted document is a conflict, unless `base` is the choice to save it again: `replace`
   * marks a base chosen over a newer copy, which must not bring back one deleted since (#616).
   */
  save(localId: string, content: AccountDocumentContent, base?: { revision: number; keyId: string; replace?: true }): Promise<SaveResult>;
  list(): Promise<ListResult>;
  open(accountId: string): Promise<OpenResult>;
  /**
   * Deletes the account copy at `revision`; local documents stay. A `keyId` from another account
   * (the page switched since the list was read) is refused as locked.
   */
  delete(accountId: string, revision: number, keyId: string): Promise<DeleteResult>;
  /** Remembers that `localId` is a local copy of `accountId` at `revision`, in the account `keyId`. */
  link(localId: string, accountId: string, revision: number, keyId: string): void;
  /** The person took a `stale` copy anyway: this device stops warning about that revision. */
  acceptStale(accountId: string, revision: number, keyId: string): void;
}

/** Why a request that needs only sign-in failed. */
function requestProblem(error: unknown): 'locked' | 'rate_limited' | 'failed' {
  if (error instanceof AccountError && error.status === 401) return 'locked';
  return error instanceof AccountError && error.status === 429 ? 'rate_limited' : 'failed';
}

/**
 * `deleted`: this browser deleted the account copy at `revision`, so a save there would bring it back.
 * `fingerprint`: the server's name for that exact stored revision (#662); links made before it lack one.
 */
type Link = { accountId: string; revision: number; deleted?: true; fingerprint?: string };
const FINGERPRINT = /^[a-f0-9]{64}$/;
type Links = Record<string, Link>;

function isContent(value: unknown): value is Omit<AccountDocumentContent, 'title'> {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.text === 'string' && (record.format === 'plain' || record.format === 'markdown');
}

/**
 * `given` keeps the links; this page's localStorage unless a test gives its own. It is read
 * only when a link is used, because merely touching a blocked localStorage throws.
 */
export function accountDocuments(account: Account, given?: RecordStorage): AccountDocumentsApi {
  const storage = () => given ?? localStorage;
  const keyId = () => account.unlocked?.keyId ?? null;
  // Links that could not be stored (storage full or blocked) are kept for this page, so saves
  // still go to the account document that was opened or saved.
  const unstored: Record<string, Links> = {};
  const seen = seenRevisions(storage);
  // Deletes that may have landed although their answer was lost; the next list settles them.
  let unanswered: { accountId: string; revision: number; key: string }[] = [];
  const getLink = (localId: string) => {
    const id = keyId();
    const key = id && keyLineage(id);
    const link = key ? (unstored[key]?.[localId] ?? readRecords<Link>(storage, ACCOUNT_LINKS_STORAGE)[key]?.[localId]) : undefined;
    return link && typeof link.accountId === 'string' && typeof link.revision === 'number' ? link : null;
  };
  // Always under the key that made the request: the page may have switched accounts since.
  const setLink = (localId: string, accountId: string, revision: number, keyId: string, fingerprint?: string) => {
    const key = keyLineage(keyId);
    const link: Link = { accountId, revision, ...(fingerprint ? { fingerprint } : {}) };
    const links = readRecords<Link>(storage, ACCOUNT_LINKS_STORAGE);
    links[key] = { ...links[key], [localId]: link };
    if (writeRecords(storage, ACCOUNT_LINKS_STORAGE, links)) delete unstored[key]?.[localId];
    else unstored[key] = { ...unstored[key], [localId]: link };
  };
  // Fingerprints of stored revisions this page just read or was told in a conflict, for the link
  // made after opening and for a replacement the person chose. Never used for an existing link:
  // its own revision may be of another history than the one read here.
  const fingerprints = new Map<string, string>();
  const revisionName = (key: string, accountId: string, revision: number) => JSON.stringify([key, accountId, revision]);
  const learn = (key: string, accountId: string, revision: number | null, fingerprint: string | undefined) => {
    if (revision !== null && fingerprint && FINGERPRINT.test(fingerprint)) fingerprints.set(revisionName(key, accountId, revision), fingerprint);
  };

  // A restored account can eventually reuse an old revision number. Copies from the
  // discarded newer history must ask again, even after the counter catches up (#662).
  const invalidateNewerLinks = (accountId: string, revision: number, keyId: string) => {
    const key = keyLineage(keyId);
    const invalidate = (links: Links | undefined): Links | undefined => {
      const newer = Object.entries(links ?? {}).filter(([, link]) => link && typeof link === 'object' && link.accountId === accountId && Number.isSafeInteger(link.revision) && link.revision > revision);
      return newer.length ? { ...links, ...Object.fromEntries(newer.map(([localId]) => [localId, { accountId, revision: 0 }])) } : undefined;
    };
    const pending = invalidate(unstored[key]);
    if (pending) unstored[key] = pending;
    const all = readRecords<Link>(storage, ACCOUNT_LINKS_STORAGE);
    const changed = invalidate(all[key]);
    if (changed && !writeRecords(storage, ACCOUNT_LINKS_STORAGE, { ...all, [key]: changed })) {
      unstored[key] = { ...changed, ...unstored[key] };
    }
  };

  /**
   * `before`: the account's seen marks, read before the request that showed the delete. `goneAt`:
   * the newest revision that may have been deleted.
   */
  const markDeleted = (accountId: string, revision: number, keyId: string, before: Marks, goneAt = revision) => {
    seen.deleted(keyId, accountId, goneAt, before);
    // Revisions of a deleted document are no longer stored: forget what this page cached for them.
    for (const name of fingerprints.keys()) {
      const [k, id] = JSON.parse(name) as [string, string, number];
      if (k === keyId && id === accountId) fingerprints.delete(name);
    }
    const key = keyLineage(keyId);
    const mark = (links: Links | undefined): Links | undefined => {
      const at = Object.entries(links ?? {}).filter(([, link]) => link.accountId === accountId && link.revision === revision);
      return at.length > 0 ? { ...links, ...Object.fromEntries(at.map(([localId, link]) => [localId, { ...link, deleted: true as const }])) } : undefined;
    };
    const kept = mark(unstored[key]);
    if (kept) unstored[key] = kept;
    const links = readRecords<Link>(storage, ACCOUNT_LINKS_STORAGE);
    const marked = mark(links[key]);
    if (marked && !writeRecords(storage, ACCOUNT_LINKS_STORAGE, { ...links, [key]: marked })) unstored[key] = { ...marked, ...unstored[key] };
  };

  /** After a key that does not decrypt: whether the account's master key is no longer `unlocked`'s, which locks this page. */
  const keyReplaced = async (unlocked: { keyId: string }): Promise<boolean> => {
    if (account.unlocked?.keyId !== unlocked.keyId) return true;
    await account.keyChanged();
    return account.unlocked?.keyId !== unlocked.keyId;
  };

  return {
    ready: () => account.unlocked !== null,
    linked: (localId) => {
      const link = getLink(localId);
      return link && { accountId: link.accountId, revision: link.revision };
    },
    link: (localId, accountId, revision, key) => setLink(localId, accountId, revision, key, fingerprints.get(revisionName(key, accountId, revision))),
    acceptStale: (accountId, revision, key) => {
      invalidateNewerLinks(accountId, revision, key);
      seen.accept(key, accountId, revision);
    },

    async save(localId, content, base) {
      const unlocked = account.use();
      if (!unlocked || (base && base.keyId !== unlocked.keyId)) return { ok: false, reason: 'locked' };
      const key = unlocked.keyId;
      const link = getLink(localId);
      const marks = seen.marks(key);
      const accountId = link?.accountId ?? localId;
      // This browser deleted it, so ask without sending anything.
      if (link?.deleted && !base) return { ok: false, reason: 'conflict', current: null, deletedRevision: link.revision, keyId: key };
      // A confirmed replacement can land even when its answer is lost. Retire old
      // links at the choice, before sending it, rather than trusting an acknowledgement.
      if (base) invalidateNewerLinks(accountId, base.revision, key);
      // The exact stored revision this save replaces: the link's, or the live copy the person chose
      // to replace. Saving a deleted document again replaces nothing stored, so it has no fence:
      // a fingerprint cached when it was opened would name a revision that is gone.
      const from = base?.revision ?? link?.revision ?? 0;
      const fence = (base ? (base.replace ? fingerprints.get(revisionName(key, accountId, from)) : undefined) : link?.fingerprint) ?? null;
      try {
        const { revision, fingerprint } = await saveDocumentFenced(account.client, unlocked, accountId, from, {
          title: content.title,
          content: { text: content.text, format: content.format },
        }, !base || base.replace === true, fence !== null && FINGERPRINT.test(fence) ? fence : null);
        setLink(localId, accountId, revision, key, fingerprint);
        // Replacing or saving again was a choice, made knowing where the account was.
        if (base) seen.accept(key, accountId, revision);
        else seen.saw(key, [{ id: accountId, revision }]);
        return { ok: true, revision };
      } catch (error) {
        if (error instanceof ConflictError) {
          learn(key, accountId, error.current, error.fingerprint);
          // Drop a deleted mark, but do not revive a revision retired by the chosen older base.
          if (link?.deleted) {
            const retired = base !== undefined && link.revision > base.revision;
            setLink(localId, accountId, retired ? 0 : link.revision, key, retired ? undefined : link.fingerprint);
          }
          const newest = Math.max(link?.revision ?? 0, newestSeen(marks[accountId]));
          const older = error.current !== null && error.current < newest ? { seen: newest } : {};
          return { ok: false, reason: 'conflict', current: error.current, keyId: key, ...older, ...(error.deletedRevision !== undefined ? { deletedRevision: error.deletedRevision } : {}) };
        }
        if (error instanceof AccountError && error.code === 'quota_exceeded') {
          const used = error.body.usedBytes;
          const quota = error.body.quotaBytes;
          return { ok: false, reason: 'quota', usedBytes: typeof used === 'number' ? used : null, quotaBytes: typeof quota === 'number' ? quota : null };
        }
        if (error instanceof AccountError && error.code === 'too_large') return { ok: false, reason: 'too_large' };
        if (error instanceof AccountError && error.code === 'document_limit') {
          const limit = error.body.documentLimit;
          return { ok: false, reason: 'document_limit', documentLimit: typeof limit === 'number' ? limit : null, ...(error.body.deletedIncluded === true ? { deletedIncluded: true as const } : {}) };
        }
        if (error instanceof AccountError && error.status === 429) return { ok: false, reason: 'rate_limited' };
        if (error instanceof AccountError && error.code === 'wrong_key') {
          await account.keyChanged(); // Another device may have replaced the key (#447).
          return { ok: false, reason: 'locked' };
        }
        if (error instanceof AccountError && error.status === 401) return { ok: false, reason: 'locked' };
        return { ok: false, reason: 'failed', status: error instanceof AccountError ? error.status : null };
      }
    },

    async list() {
      const unlocked = account.use();
      if (!unlocked) return { ok: false, reason: 'locked' };
      const marks = seen.marks(unlocked.keyId);
      try {
        const listed = await listDocuments(account.client, unlocked);
        const revisions = new Map(listed.docs.map(({ id, revision }) => [id, revision]));
        unanswered = unanswered.filter(({ accountId, revision, key }) => {
          if (key !== unlocked.keyId) return true;
          if (!revisions.has(accountId)) markDeleted(accountId, revision, key, marks, Math.max(revision, newestSeen(marks[accountId])));
          return revisions.get(accountId) === revision; // Still there: the delete may yet land.
        });
        seen.saw(unlocked.keyId, listed.docs);
        const docs = listed.docs.map((doc) => {
          const stale = staleAt(marks[doc.id], doc.revision);
          return stale ? { ...doc, stale } : doc;
        });
        return { ok: true, keyId: unlocked.keyId, ...listed, docs };
      } catch (error) {
        if (error instanceof WrongKeyError && (await keyReplaced(unlocked))) return { ok: false, reason: 'locked' };
        return { ok: false, reason: requestProblem(error) };
      }
    },

    async open(accountId) {
      const unlocked = account.use();
      if (!unlocked) return { ok: false, reason: 'locked' };
      const marks = seen.marks(unlocked.keyId);
      let read;
      try {
        read = await account.client.get(accountId);
      } catch (error) {
        return { ok: false, reason: requestProblem(error) };
      }
      if (!read) return { ok: false, reason: 'missing' };
      try {
        const stored = await decryptStoredDocument<unknown>(unlocked, accountId, read);
        learn(unlocked.keyId, accountId, stored.revision, read.fingerprint);
        if (typeof stored.title !== 'string' || !isContent(stored.content)) return { ok: false, reason: 'unreadable' };
        seen.saw(unlocked.keyId, [{ id: accountId, revision: stored.revision }]);
        const stale = staleAt(marks[accountId], stored.revision);
        return { ok: true, id: accountId, revision: stored.revision, keyId: unlocked.keyId, content: { title: stored.title, text: stored.content.text, format: stored.content.format }, ...(stale ? { stale } : {}) };
      } catch (error) {
        if (error instanceof AccountError) return { ok: false, reason: requestProblem(error) };
        // Opening failed in the browser: a key or envelope that does not decrypt, perhaps
        // because another device replaced the master key.
        return error instanceof WrongKeyError && (await keyReplaced(unlocked)) ? { ok: false, reason: 'locked' } : { ok: false, reason: 'unreadable' };
      }
    },

    async delete(accountId, revision, key) {
      const unlocked = account.unlocked;
      if (!unlocked || unlocked.keyId !== key) return { ok: false, reason: 'locked' };
      const marks = seen.marks(key);
      let result: DeleteResult = { ok: true };
      try {
        await deleteStoredDocument(account.client, unlocked, accountId, revision);
      } catch (error) {
        if (error instanceof ConflictError) return { ok: false, reason: 'conflict' };
        if (error instanceof AccountError && error.code === 'wrong_key') {
          await account.keyChanged();
          return { ok: false, reason: 'locked' };
        }
        if (!(error instanceof AccountError) || error.status !== 404) {
          const reason = requestProblem(error);
          if (reason === 'failed') unanswered.push({ accountId, revision, key });
          return { ok: false, reason };
        }
        result = { ok: false, reason: 'missing' }; // Perhaps an earlier try landed and its answer was lost.
      }
      // Already gone: perhaps another device deleted a newer revision than this one.
      markDeleted(accountId, revision, key, marks, result.ok ? revision : Math.max(revision, newestSeen(marks[accountId])));
      return result;
    },
  };
}
