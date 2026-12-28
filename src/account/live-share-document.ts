/**
 * Local, unconnected foundation for #692. The working copy is a normal account document
 * payload in a different encrypted container. Only the owner account can open its wrapped
 * key. UI must supply an explicitly reviewed source + original destination consistent with the durable
 * original binding before exposing Save Back. No polling, editor or persistence is wired here.
 */
import type { Account } from './account';
import type { AccountDispatchGuard } from './client';
import { AccountLockedError } from './account';
import type { AccountDocumentContent } from './documents';
import { openLiveDocument, unwrapLiveKey } from './keys';
import { decryptStoredDocument, saveDocument } from './session';
import type { StoredVersion } from '../editor/versions';
import { VERSIONS_MAX, VERSIONS_MAX_BYTES } from '../editor/version-policy';

import { isLiveId, liveRecord, parseLiveIdentity, parseLiveContent, parseLiveEnvelope, sameLiveIdentity, type LiveIdentity } from './live-share-protocol';
export type { LiveIdentity } from './live-share-protocol';

export interface ReviewedLiveRevision {
  identity: LiveIdentity;
  content: AccountDocumentContent;
  keyId: string;
  originalId: string;
  grantPresent: boolean;
  originalDeleted?: true;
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

const isId = isLiveId;
const record = liveRecord;
const validIdentity = (h: LiveIdentity): boolean => parseLiveIdentity(h) !== undefined;
function sameIdentity(a: LiveIdentity, b: Record<string, unknown>): boolean {
  const parsed = parseLiveIdentity(b); return !!parsed && sameLiveIdentity(a, parsed);
}
function documentContent(value: unknown): AccountDocumentContent {
  const c = parseLiveContent(value);
  if (!c) throw new LiveSaveBackError('invalid_source');
  return c;
}

function sameContent(a: AccountDocumentContent, b: AccountDocumentContent): boolean {
  return a.title === b.title && a.text === b.text && a.format === b.format;
}

function envelope(value: unknown) {
  const c = parseLiveEnvelope(value);
  if (!c) throw new LiveSaveBackError('invalid_source');
  return c;
}

export type OwnerAccount = Pick<Account, 'client' | 'use' | 'unlocked'>;

async function readOwnedPayload(account: OwnerAccount, identity: LiveIdentity, historical = false) {
  const { id, generation, revision, commitId, epoch } = identity;
  const expected = { id, generation, revision, commitId, epoch };
  if (!validIdentity(expected)) throw new LiveSaveBackError('invalid_source');
  const unlocked = account.use();
  if (!unlocked) throw new AccountLockedError();
  const reply = record(await (historical ? account.client.liveOwnerHistory(expected.id, expected, undefined, () => account.unlocked === unlocked) : account.client.liveOwnerContent(expected.id, expected, undefined, () => account.unlocked === unlocked)));
  const head = record(reply?.head);
  if (!head || !sameIdentity(expected, head)) throw new LiveSaveBackError('source_changed');
  if (typeof head.originalId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(head.originalId)) throw new LiveSaveBackError('invalid_source');
  const key = await unwrapLiveKey(unlocked.masterKey, expected.id, expected.generation, expected.epoch, head.originalId, envelope(head.wrappedKey));
  const content = documentContent(await openLiveDocument(key, expected, envelope(reply?.content)));
  if (account.unlocked !== unlocked) throw new AccountLockedError();
  return { identity: expected, content, keyId: unlocked.keyId, originalId: head.originalId, head };
}

/** Read exactly the inspected revision using the owner's account, never the share token. */
export async function readOwnedLiveRevision(account: OwnerAccount, identity: LiveIdentity): Promise<ReviewedLiveRevision> {
  const { head, ...reviewed } = await readOwnedPayload(account, identity);
  if (typeof head.grantPresent !== 'boolean') throw new LiveSaveBackError('invalid_source');
  if (Object.hasOwn(head, 'originalDeleted') && head.originalDeleted !== true) throw new LiveSaveBackError('invalid_source');
  return { ...reviewed, grantPresent: head.grantPresent, ...(head.originalDeleted === true ? { originalDeleted: true as const } : {}) };
}

/** Ciphertext size is not the plaintext character count shown by the ordinary history dialog. */
export interface LiveHistoryInfo extends LiveIdentity {
  savedAt: number;
  keptAt: number;
  sealedBytes: number;
}

function historyInfo(value: unknown): LiveHistoryInfo {
  const row = record(value);
  if (!row || !validIdentity(row as unknown as LiveIdentity) ||
      typeof row.savedAt !== 'number' || !Number.isSafeInteger(row.savedAt) ||
      typeof row.keptAt !== 'number' || !Number.isSafeInteger(row.keptAt) ||
      typeof row.sealedBytes !== 'number' || !Number.isSafeInteger(row.sealedBytes) || row.sealedBytes < 1 || row.sealedBytes > VERSIONS_MAX_BYTES) throw new LiveSaveBackError('invalid_source');
  const identity = row as unknown as LiveIdentity;
  return { id: identity.id, generation: identity.generation, revision: identity.revision, commitId: identity.commitId, epoch: identity.epoch,
    savedAt: row.savedAt, keptAt: row.keptAt, sealedBytes: row.sealedBytes };
}

/** Metadata is intentionally owner-only; plaintext counts require decryption of a version. */
export async function listOwnedLiveHistory(account: OwnerAccount, id: string): Promise<LiveHistoryInfo[]> {
  if (!isId(id)) throw new LiveSaveBackError('invalid_source');
  const unlocked = account.use();
  if (!unlocked) throw new AccountLockedError();
  const response = record(await account.client.liveOwnerHistory(id, undefined, undefined, () => account.unlocked === unlocked));
  if (account.unlocked !== unlocked) throw new AccountLockedError();
  if (!Array.isArray(response?.versions) || response.versions.length > VERSIONS_MAX) throw new LiveSaveBackError('invalid_source');
  const versions = response.versions.map(historyInfo);
  if (versions.some((v, i) => v.id !== id || (i > 0 && (v.revision >= versions[i - 1]!.revision || v.generation !== versions[i - 1]!.generation))) ||
      versions.reduce((sum, v) => sum + v.sealedBytes, 0) > VERSIONS_MAX_BYTES) throw new LiveSaveBackError('invalid_source');
  return versions;
}

/** Load exactly one retained snapshot into the same StoredVersion shape used for normal
 * history diff and Open as new document. This never writes an original or a live head. */
export async function readOwnedLiveHistoryVersion(account: OwnerAccount, info: LiveHistoryInfo): Promise<StoredVersion> {
  const expected = historyInfo(info);
  const { content, head } = await readOwnedPayload(account, expected, true);
  const actual = historyInfo(head);
  if (expected.savedAt !== actual.savedAt || expected.keptAt !== actual.keptAt || expected.sealedBytes !== actual.sealedBytes) throw new LiveSaveBackError('source_changed');
  return { documentId: expected.id, revision: expected.revision, savedAt: expected.savedAt, keptAt: expected.keptAt,
    size: 2 * content.text.length, ...content };
}

/** Read the exact private original via the same normal account decryption code, with an
 * opaque fingerprint from its immutable stored object. Only an explicit user confirmation
 * of this snapshot can be passed to Save Back. */
export async function readConfirmedOriginal(account: OwnerAccount, id: string): Promise<ConfirmedOriginal> {
  const unlocked = account.use();
  if (!unlocked) throw new AccountLockedError();
  const stored = await account.client.get(id, () => account.unlocked === unlocked);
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
export async function saveReviewedLiveRevisionBack(account: OwnerAccount, reviewed: ReviewedLiveRevision, original: ConfirmedOriginal, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<number> {
  if (reviewed.originalDeleted) throw new LiveSaveBackError('original_changed');
  const source = { identity: { ...reviewed.identity }, content: documentContent(reviewed.content), keyId: reviewed.keyId, originalId: reviewed.originalId, grantPresent: reviewed.grantPresent };
  const target = { ...original, content: documentContent(original.content) };
  if (signal?.aborted || (guard && !guard())) throw new LiveSaveBackError('wrong_account');
  const unlocked = account.use();
  if (!unlocked || unlocked.keyId !== source.keyId || unlocked.keyId !== target.keyId) throw new LiveSaveBackError('wrong_account');
  if (target.id !== source.originalId || !/^[a-f0-9]{64}$/.test(target.fingerprint) || !Number.isSafeInteger(target.revision) || target.revision < 1 || target.id === source.identity.id) throw new LiveSaveBackError('original_changed');
  const fresh = await readOwnedLiveRevision(account, source.identity);
  if (fresh.originalDeleted) throw new LiveSaveBackError('original_changed');
  if (fresh.originalId !== target.id || fresh.originalId !== source.originalId || fresh.grantPresent !== source.grantPresent || !sameContent(fresh.content, source.content)) throw new LiveSaveBackError('source_changed');
  const stored = await readConfirmedOriginal(account, target.id);
  if (stored.revision !== target.revision || stored.fingerprint !== target.fingerprint || !sameContent(stored.content, target.content)) {
    throw new LiveSaveBackError('original_changed');
  }
  if (account.unlocked !== unlocked || signal?.aborted || (guard && !guard())) throw new AccountLockedError();
  return saveDocument(account.client, unlocked, target.id, target.revision, { title: source.content.title, content: { text: source.content.text, format: source.content.format } }, true, { ...source.identity, grantPresent: source.grantPresent, fingerprint: target.fingerprint }, () => account.unlocked === unlocked && !signal?.aborted && (!guard || guard()));
}
