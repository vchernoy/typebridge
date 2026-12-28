/**
 * Local, unconnected foundation for #692. The working copy is a normal account document
 * payload in a different encrypted container. Only the owner account can open its wrapped
 * key. UI must supply an explicitly reviewed source + original destination consistent with the durable
 * original binding before exposing Save Back. No polling, editor or persistence is wired here.
 */
import type { Account } from './account';
import { AccountLockedError } from './account';
import type { AccountDocumentContent } from './documents';
import { openLiveDocument, unwrapLiveKey } from './keys';
import { decryptStoredDocument, saveDocument } from './session';

export interface LiveIdentity {
  id: string;
  generation: string;
  revision: number;
  commitId: string;
  epoch: number;
}

export interface ReviewedLiveRevision {
  identity: LiveIdentity;
  content: AccountDocumentContent;
  keyId: string;
  originalId: string;
  grantPresent: boolean;
}

export interface ConfirmedOriginal {
  /** The UI must explicitly confirm the immutable owner-only original binding. */
  id: string;
  revision: number;
  fingerprint: string;
  keyId: string;
  content: AccountDocumentContent;
}

export class LiveSaveBackError extends Error {
  constructor(readonly reason: 'invalid_source' | 'source_changed' | 'original_changed' | 'wrong_account') {
    super(reason);
    this.name = 'LiveSaveBackError';
  }
}

const isId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);
const record = (v: unknown): Record<string, unknown> | undefined => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
const validIdentity = (h: LiveIdentity): boolean =>
  isId(h.id) && isId(h.generation) && isId(h.commitId) && Number.isSafeInteger(h.revision) && h.revision >= 1 && h.revision <= 4096 &&
  Number.isSafeInteger(h.epoch) && h.epoch >= 1 && h.epoch <= h.revision;

function sameIdentity(a: LiveIdentity, b: Record<string, unknown>): boolean {
  return a.id === b.id && a.generation === b.generation && a.revision === b.revision && a.commitId === b.commitId && a.epoch === b.epoch;
}

function documentContent(value: unknown): AccountDocumentContent {
  const c = record(value);
  if (!c || Object.keys(c).length !== 3 || typeof c.title !== 'string' || typeof c.text !== 'string' || (c.format !== 'plain' && c.format !== 'markdown')) {
    throw new LiveSaveBackError('invalid_source');
  }
  return { title: c.title, text: c.text, format: c.format };
}

function sameContent(a: AccountDocumentContent, b: AccountDocumentContent): boolean {
  return a.title === b.title && a.text === b.text && a.format === b.format;
}

function envelope(value: unknown) {
  const c = record(value);
  if (!c || Object.keys(c).length !== 3 || c.v !== 1 || typeof c.iv !== 'string' || typeof c.ct !== 'string') throw new LiveSaveBackError('invalid_source');
  return { v: 1 as const, iv: c.iv, ct: c.ct };
}

type OwnerAccount = Pick<Account, 'client' | 'use' | 'unlocked'>;

/** Read exactly the inspected revision using the owner's account, never the share token. */
export async function readOwnedLiveRevision(account: OwnerAccount, identity: LiveIdentity): Promise<ReviewedLiveRevision> {
  const expected = { ...identity };
  if (!validIdentity(expected)) throw new LiveSaveBackError('invalid_source');
  const unlocked = account.use();
  if (!unlocked) throw new AccountLockedError();
  const reply = record(await account.client.liveOwnerContent(expected.id, expected));
  const head = record(reply?.head);
  if (!head || !sameIdentity(expected, head)) throw new LiveSaveBackError('source_changed');
  if (typeof head.originalId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(head.originalId) || typeof head.grantPresent !== 'boolean') throw new LiveSaveBackError('invalid_source');
  const key = await unwrapLiveKey(unlocked.masterKey, expected.id, expected.generation, expected.epoch, head.originalId, envelope(head.wrappedKey));
  const content = documentContent(await openLiveDocument(key, expected, envelope(reply?.content)));
  if (account.unlocked !== unlocked) throw new AccountLockedError();
  return { identity: expected, content, keyId: unlocked.keyId, originalId: head.originalId, grantPresent: head.grantPresent };
}

/** Read the exact private original via the same normal account decryption code, with an
 * opaque fingerprint from its immutable stored object. Only an explicit user confirmation
 * of this snapshot can be passed to Save Back. */
export async function readConfirmedOriginal(account: OwnerAccount, id: string): Promise<ConfirmedOriginal> {
  const unlocked = account.use();
  if (!unlocked) throw new AccountLockedError();
  const stored = await account.client.get(id);
  if (!stored || stored.id !== id || !stored.fingerprint || !/^[a-f0-9]{64}$/.test(stored.fingerprint)) throw new LiveSaveBackError('original_changed');
  const opened = await decryptStoredDocument<Omit<AccountDocumentContent, 'title'>>(unlocked, id, stored);
  if (account.unlocked !== unlocked) throw new AccountLockedError();
  return { id, revision: opened.revision, keyId: unlocked.keyId, fingerprint: stored.fingerprint, content: documentContent({ title: opened.title, text: opened.content?.text, format: opened.content?.format }) };
}

/**
 * Save the reviewed revision to its durably bound private original. A stale source, revoke
 * or reissue, restored/divergent original, deletion or newer original fails the atomic
 * private CAS, even between the checks below and PUT. No retry, relink, or resurrection.
 * A full rollback of every row and object to an identical state needs an external fence.
 * Unconnected and disabled until the remaining #692 gates are complete.
 */
export async function saveReviewedLiveRevisionBack(account: OwnerAccount, reviewed: ReviewedLiveRevision, original: ConfirmedOriginal): Promise<number> {
  const source = { identity: { ...reviewed.identity }, content: documentContent(reviewed.content), keyId: reviewed.keyId, originalId: reviewed.originalId, grantPresent: reviewed.grantPresent };
  const target = { ...original, content: documentContent(original.content) };
  const unlocked = account.use();
  if (!unlocked || unlocked.keyId !== source.keyId || unlocked.keyId !== target.keyId) throw new LiveSaveBackError('wrong_account');
  if (target.id !== source.originalId || !/^[a-f0-9]{64}$/.test(target.fingerprint) || !Number.isSafeInteger(target.revision) || target.revision < 1 || target.id === source.identity.id) throw new LiveSaveBackError('original_changed');
  const fresh = await readOwnedLiveRevision(account, source.identity);
  if (fresh.originalId !== target.id || fresh.originalId !== source.originalId || fresh.grantPresent !== source.grantPresent || !sameContent(fresh.content, source.content)) throw new LiveSaveBackError('source_changed');
  const stored = await readConfirmedOriginal(account, target.id);
  if (stored.revision !== target.revision || stored.fingerprint !== target.fingerprint || !sameContent(stored.content, target.content)) {
    throw new LiveSaveBackError('original_changed');
  }
  if (account.unlocked !== unlocked) throw new AccountLockedError();
  return saveDocument(account.client, unlocked, target.id, target.revision, { title: source.content.title, content: { text: source.content.text, format: source.content.format } }, true, { ...source.identity, grantPresent: source.grantPresent, fingerprint: target.fingerprint });
}
