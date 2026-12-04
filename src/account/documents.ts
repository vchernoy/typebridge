/**
 * Saving one document to the account and opening one from it (#435). The page that owns the
 * account (the host page, or the single editor) runs these; editor windows call them through
 * the host. Results are plain data, not class instances, because an editor window is another
 * JavaScript realm where `instanceof` against the host's classes does not work.
 *
 * Each browser remembers which account document a local document was saved as, and at which
 * revision (`typebridge.accountLinks.v1`, per account key). A save writes on top of that
 * revision, so a newer save from another device is reported as a conflict, never overwritten
 * silently. Nothing here runs unless the person chooses Save to account or Open from account.
 */
import type { Account } from './account';
import { AccountError, ConflictError } from './client';
import { listDocuments, openStoredDocument, saveDocument } from './session';

export const ACCOUNT_LINKS_STORAGE = 'typebridge.accountLinks.v1';

export interface AccountDocumentContent {
  title: string;
  text: string;
  format: 'plain' | 'markdown';
}

export type SaveResult =
  | { ok: true; revision: number }
  | { ok: false; reason: 'locked' }
  /** The account copy moved on (`current`) or was deleted (`current` null) since this device's last save. */
  | { ok: false; reason: 'conflict'; current: number | null; deletedRevision?: number }
  | { ok: false; reason: 'quota'; usedBytes: number | null; quotaBytes: number | null }
  | { ok: false; reason: 'too_large' }
  | { ok: false; reason: 'failed'; status: number | null };

export type ListResult =
  | { ok: true; docs: { id: string; title: string; revision: number; updatedAt: number; size: number }[]; usedBytes: number; quotaBytes: number | null }
  | { ok: false; reason: 'locked' | 'failed' };

export type OpenResult = { ok: true; id: string; revision: number; content: AccountDocumentContent } | { ok: false; reason: 'locked' | 'missing' | 'unreadable' | 'failed' };

/** What editor windows call. Every method resolves; none throws. */
export interface AccountDocumentsApi {
  /** Whether the account is unlocked on the owning page. */
  ready(): boolean;
  /** The revision this browser last saved or opened for `localId`, or null if never. */
  linked(localId: string): { accountId: string; revision: number } | null;
  /** Saves on top of the linked revision, or on top of `base` when the person chose to replace. */
  save(localId: string, content: AccountDocumentContent, base?: number): Promise<SaveResult>;
  list(): Promise<ListResult>;
  open(accountId: string): Promise<OpenResult>;
  /** Remembers that `localId` is a local copy of `accountId` at `revision`. */
  link(localId: string, accountId: string, revision: number): void;
}

type Links = Record<string, { accountId: string; revision: number }>;

type LinkStorage = Pick<Storage, 'getItem' | 'setItem'>;

function readLinks(storage: () => LinkStorage): Record<string, Links> {
  try {
    const parsed: unknown = JSON.parse(storage().getItem(ACCOUNT_LINKS_STORAGE) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, Links>) : {};
  } catch {
    return {};
  }
}

function writeLinks(storage: () => LinkStorage, links: Record<string, Links>): boolean {
  try {
    storage().setItem(ACCOUNT_LINKS_STORAGE, JSON.stringify(links));
    return true;
  } catch {
    return false;
  }
}

function isContent(value: unknown): value is Omit<AccountDocumentContent, 'title'> {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.text === 'string' && (record.format === 'plain' || record.format === 'markdown');
}

/**
 * `given` keeps the links; this page's localStorage unless a test gives its own. It is read
 * only when a link is used, because merely touching a blocked localStorage throws.
 */
export function accountDocuments(account: Account, given?: LinkStorage): AccountDocumentsApi {
  const storage = () => given ?? localStorage;
  const keyId = () => account.unlocked?.keyId ?? null;
  // Links that could not be stored (storage full or blocked) are kept for this page, so saves
  // still go to the account document that was opened or saved.
  const unstored: Record<string, Links> = {};
  const getLink = (localId: string) => {
    const key = keyId();
    const link = key ? (unstored[key]?.[localId] ?? readLinks(storage)[key]?.[localId]) : undefined;
    return link && typeof link.accountId === 'string' && typeof link.revision === 'number' ? link : null;
  };
  const setLink = (localId: string, accountId: string, revision: number) => {
    const key = keyId();
    if (!key) return;
    const links = readLinks(storage);
    links[key] = { ...links[key], [localId]: { accountId, revision } };
    if (writeLinks(storage, links)) delete unstored[key]?.[localId];
    else unstored[key] = { ...unstored[key], [localId]: { accountId, revision } };
  };

  return {
    ready: () => account.unlocked !== null,
    linked: getLink,
    link: setLink,

    async save(localId, content, base) {
      const unlocked = account.unlocked;
      if (!unlocked) return { ok: false, reason: 'locked' };
      const link = getLink(localId);
      const accountId = link?.accountId ?? localId;
      try {
        const revision = await saveDocument(account.client, unlocked, accountId, base ?? link?.revision ?? 0, {
          title: content.title,
          content: { text: content.text, format: content.format },
        });
        setLink(localId, accountId, revision);
        return { ok: true, revision };
      } catch (error) {
        if (error instanceof ConflictError) return { ok: false, reason: 'conflict', current: error.current, ...(error.deletedRevision !== undefined ? { deletedRevision: error.deletedRevision } : {}) };
        if (error instanceof AccountError && error.code === 'quota_exceeded') {
          const used = error.body.usedBytes;
          const quota = error.body.quotaBytes;
          return { ok: false, reason: 'quota', usedBytes: typeof used === 'number' ? used : null, quotaBytes: typeof quota === 'number' ? quota : null };
        }
        if (error instanceof AccountError && error.code === 'too_large') return { ok: false, reason: 'too_large' };
        if (error instanceof AccountError && (error.status === 401 || error.code === 'wrong_key')) return { ok: false, reason: 'locked' };
        return { ok: false, reason: 'failed', status: error instanceof AccountError ? error.status : null };
      }
    },

    async list() {
      const unlocked = account.unlocked;
      if (!unlocked) return { ok: false, reason: 'locked' };
      try {
        const listed = await listDocuments(account.client, unlocked);
        return { ok: true, ...listed, docs: listed.docs.map(({ id, title, revision, updatedAt, size }) => ({ id, title, revision, updatedAt, size })) };
      } catch (error) {
        return { ok: false, reason: error instanceof AccountError && error.status === 401 ? 'locked' : 'failed' };
      }
    },

    async open(accountId) {
      const unlocked = account.unlocked;
      if (!unlocked) return { ok: false, reason: 'locked' };
      try {
        const stored = await openStoredDocument(account.client, unlocked, accountId);
        if (!stored) return { ok: false, reason: 'missing' };
        if (typeof stored.title !== 'string' || !isContent(stored.content)) return { ok: false, reason: 'unreadable' };
        return { ok: true, id: accountId, revision: stored.revision, content: { title: stored.title, text: stored.content.text, format: stored.content.format } };
      } catch (error) {
        if (error instanceof AccountError) return { ok: false, reason: error.status === 401 ? 'locked' : 'failed' };
        // Opening failed in the browser: a key or envelope that does not decrypt.
        return { ok: false, reason: 'unreadable' };
      }
    },
  };
}
