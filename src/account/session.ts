/**
 * Account operations on top of the API client and the key model (#435): set up the master key,
 * unlock it, manage unlock methods, and save, open and list encrypted documents. The master key
 * exists only in memory here; the server sees wrapped keys and ciphertext only.
 */
import { AccountClient, AccountError, ConflictError, type LiveAccountGuard, type DocSummary, type StoredDoc, type AccountDispatchGuard } from './client';
import {
  createMasterKey,
  generateKey,
  generateRecoveryCode,
  openMasterKeyCopy,
  openDocument,
  sealDocument,
  unwrapDocumentKey,
  unwrapMasterKey,
  wrapDocumentKey,
  rewrapDocumentKey,
  WrongKeyError,
  type MasterKeyCopy,
  type UnlockMethod,
  type WrappedMasterKey,
} from './keys';
import type { PasskeyProvider } from './passkey';
import { randomId, rotatedKeyId } from './key-lineage';

export { keyLineage } from './key-lineage';

/**
 * The unlocked master key and its id, which every unlock method of the account shares. The key
 * cannot be exported (#448), so adding a passkey needs an UnlockProof.
 */
export interface Unlocked {
  masterKey: CryptoKey;
  keyId: string;
}

/** The account already has a master key (perhaps set up on another device): unlock it instead. */
export class AlreadySetUpError extends Error {
  constructor() {
    super('This account is already set up; unlock it instead');
    this.name = 'AlreadySetUpError';
  }
}

/** The account has no such unlock method. */
export class NoSuchMethodError extends Error {
  constructor(readonly method: UnlockMethod) {
    super(`This account has no ${method} unlock`);
    this.name = 'NoSuchMethodError';
  }
}

export interface AccountState {
  setUp: boolean;
  methods: UnlockMethod[];
}

/** A decrypted document: its title and whatever content the editor stores. */
export interface AccountDocument<T = unknown> {
  title: string;
  content: T;
}

export interface DocumentEntry {
  id: string;
  revision: number;
  title: string;
  size: number;
  updatedAt: number;
}

function newKeyId(): string {
  return `mk_${randomId()}`;
}

export async function accountState(client: AccountClient): Promise<AccountState> {
  const keys = await client.keys();
  return { setUp: keys.length > 0, methods: keys.map((key) => key.method) };
}

/**
 * A master key and recovery code made in the browser but not stored yet. The key is already
 * wrapped by the code (`recovery`), so the key itself never needs to be exported (#448).
 */
export interface PendingSetUp extends Unlocked {
  recoveryCode: string;
  recovery: WrappedMasterKey;
}

/**
 * An unlock method the account already has, asked again to add or replace a passkey (#448):
 * the session's master key cannot be exported, so the stored wrapper is opened once more.
 */
export type UnlockProof = { method: 'recovery-code' | 'passphrase'; secret: string } | { method: 'passkey-prf' };

async function prepared(recoveryCode: string): Promise<{ masterKey: CryptoKey; recovery: WrappedMasterKey; recoveryCode: string }> {
  return { ...(await createMasterKey(recoveryCode)), recoveryCode };
}

/**
 * Makes the master key and its recovery code without storing anything. Show the code, keep the
 * result until `commitSetUp` succeeds, and retry with the same result if it fails: a write whose
 * answer was lost may have stored this key, and only this code opens it.
 */
export async function prepareSetUp(): Promise<PendingSetUp> {
  return { ...(await prepared(generateRecoveryCode())), keyId: newKeyId() };
}

/**
 * Stores a prepared master key wrapped by its recovery code. Safe to retry: if this key is
 * already stored (an earlier attempt landed), it succeeds. If another device set the account up
 * with a different key first, throws AlreadySetUpError and stores nothing.
 */
export async function commitSetUp(client: AccountClient, pending: PendingSetUp): Promise<Unlocked> {
  const unlocked = { masterKey: pending.masterKey, keyId: pending.keyId };
  const existing = await client.keys();
  if (existing.length > 0) {
    if (existing.every((key) => key.keyId === pending.keyId)) return unlocked;
    throw new AlreadySetUpError();
  }
  try {
    await client.putKey(pending.recovery, pending.keyId, 0);
  } catch (error) {
    if (error instanceof ConflictError) {
      if (error.keyId === pending.keyId) return unlocked;
      throw new AlreadySetUpError();
    }
    throw error;
  }
  return unlocked;
}

/**
 * First set-up in one step, for callers that can show the code only afterwards. Prefer
 * prepareSetUp and commitSetUp, which keep the code if the write fails.
 */
export async function setUpAccount(client: AccountClient): Promise<PendingSetUp> {
  const pending = await prepareSetUp();
  await commitSetUp(client, pending);
  return pending;
}

/** Unlocks with a recovery code, passphrase or passkey PRF output; throws WrongKeyError when it does not match. */
export async function unlock(client: AccountClient, method: UnlockMethod, secret: string | Uint8Array): Promise<Unlocked> {
  const stored = (await client.keys()).find((key) => key.method === method);
  if (!stored) throw new NoSuchMethodError(method);
  return { masterKey: await unwrapMasterKey(stored.wrapped, secret), keyId: stored.keyId };
}

/**
 * A short-lived copy of the session's master key, from the stored wrapper that `proof` opens
 * (#448). Throws WrongKeyError when the secret does not open it, or opens another key, and a
 * ConflictError when the account's key is no longer the session's (another device replaced it).
 */
async function masterKeyCopy(client: AccountClient, unlocked: Unlocked, proof: UnlockProof, passkeys?: PasskeyProvider): Promise<MasterKeyCopy> {
  const stored = (await client.keys()).find((key) => key.method === proof.method);
  if (!stored) throw new NoSuchMethodError(proof.method);
  if (stored.keyId !== unlocked.keyId) throw new ConflictError({ error: 'conflict', keyId: stored.keyId });
  let secret: string | Uint8Array;
  if (proof.method === 'passkey-prf') {
    if (!passkeys) throw new TypeError('A passkey proof needs a passkey provider');
    if (!stored.wrapped.credential || !stored.wrapped.prfSalt) throw new WrongKeyError();
    secret = await passkeys.secret(stored.wrapped.credential, stored.wrapped.prfSalt);
  } else secret = proof.secret;
  return openMasterKeyCopy(stored.wrapped, secret, unlocked.masterKey);
}

/**
 * Adds a passkey as an unlock method, or replaces the one there, after `proof` opens the master
 * key again (#448); a wrong proof is refused before the new passkey is made. Its credential id
 * and PRF salt are stored beside the wrapped key so any device the passkey reaches can unlock.
 */
export async function setPasskey(client: AccountClient, unlocked: Unlocked, passkeys: PasskeyProvider, proof: UnlockProof): Promise<void> {
  const copy = await masterKeyCopy(client, unlocked, proof, passkeys);
  let wrapped: WrappedMasterKey;
  try {
    const created = await passkeys.create();
    wrapped = { ...(await copy.wrap('passkey-prf', created.secret)), credential: created.credential, prfSalt: created.prfSalt };
  } finally {
    copy.drop();
  }
  const current = (await client.keys()).find((key) => key.method === 'passkey-prf');
  await client.putKey(wrapped, unlocked.keyId, current?.version ?? 0);
}

/** Unlocks with the account's passkey; throws WrongKeyError when it does not match. */
export async function unlockWithPasskey(client: AccountClient, passkeys: PasskeyProvider): Promise<Unlocked> {
  const stored = (await client.keys()).find((key) => key.method === 'passkey-prf');
  if (!stored) throw new NoSuchMethodError('passkey-prf');
  if (!stored.wrapped.credential || !stored.wrapped.prfSalt) throw new WrongKeyError();
  const secret = await passkeys.secret(stored.wrapped.credential, stored.wrapped.prfSalt);
  return { masterKey: await unwrapMasterKey(stored.wrapped, secret), keyId: stored.keyId };
}

/** A replacement master key and its recovery code, made in the browser but not stored yet (#447). */
export interface PendingRotation extends PendingSetUp {
  /** The key it replaces. */
  fromKeyId: string;
}

/** The account has Live Share copies, whose keys the current master key wraps: it cannot be replaced yet. */
export class LiveSharePresentError extends Error {
  constructor() {
    super('This account has Live Share copies; its key cannot be replaced');
    this.name = 'LiveSharePresentError';
  }
}

/**
 * A stored document whose key or title does not open, so the key cannot be wrapped again. The title
 * cannot be read then; `savedAt` is the time that the document list shows beside a title.
 */
export class UnreadableDocumentError extends WrongKeyError {
  constructor(readonly savedAt: number) {
    super();
    this.name = 'UnreadableDocumentError';
  }
}

/** Makes a new master key to replace `unlocked`'s, with `recoveryCode` (or a new one); stores nothing. */
export async function prepareRotation(unlocked: Unlocked, recoveryCode = generateRecoveryCode()): Promise<PendingRotation> {
  return { ...(await prepared(recoveryCode)), keyId: rotatedKeyId(unlocked.keyId), fromKeyId: unlocked.keyId };
}

async function rewrapForRotation(from: Unlocked, to: Unlocked, { id, revision, updatedAt, wrappedKey: stored, sealedTitle }: DocSummary) {
  try {
    const wrappedKey = await rewrapDocumentKey(from.masterKey, to.masterKey, stored, id);
    // Opening the existing title checks both the new wrapper and its document-key identity.
    await openDocument(await unwrapDocumentKey(to.masterKey, wrappedKey, id), id, revision, 'title', sealedTitle);
    return { id, revision, wrappedKey };
  } catch (error) {
    throw error instanceof WrongKeyError ? new UnreadableDocumentError(updatedAt) : error;
  }
}

/**
 * Replaces the master key with a prepared one, which revokes every old unlock method (#447): the
 * recovery code changes, every document's key is wrapped again by the new master key, and the
 * passkey and passphrase, which wrap the old key, are removed. Afterwards the old code, or a kept
 * copy of an old wrapper, opens no current document key. Copies of document rows taken before
 * still open with an old unlock method, but only the revisions copied: each save has a new document key.
 *
 * Safe to retry with the same `pending`: a rotation whose answer was lost counts as done. Lists
 * again when a save or delete changed the documents meanwhile. Throws ConflictError when the
 * account's key is not `unlocked`'s any more, LiveSharePresentError while it has Live Share copies,
 * UnreadableDocumentError when a document does not open; then nothing is sent.
 */
export async function commitRotation(client: AccountClient, unlocked: Unlocked, pending: PendingRotation): Promise<Unlocked> {
  const result = { masterKey: pending.masterKey, keyId: pending.keyId };
  if (pending.fromKeyId !== unlocked.keyId) throw new Error('This rotation replaces another key');
  const recovery = pending.recovery;
  // Verify the saved replacement code opens this master key before changing server state (#790).
  const verified = await openMasterKeyCopy(recovery, pending.recoveryCode, pending.masterKey);
  verified.drop();
  for (let attempt = 0; ; attempt++) {
    // Already replaced, by this rotation or another: then the listed keys are not the old key's.
    const keys = await client.keys();
    if (keys.length > 0 && keys.every((key) => key.keyId === pending.keyId)) return result;
    if (keys.some((key) => key.keyId !== unlocked.keyId)) throw new ConflictError({ error: 'conflict', keyId: keys.find((key) => key.keyId !== unlocked.keyId)!.keyId });
    const { docs } = await client.list();
    try {
      const rewrapped = await Promise.all(docs.map((doc) => rewrapForRotation(unlocked, pending, doc)));
      await client.rotate({ fromKeyId: unlocked.keyId, toKeyId: pending.keyId, recovery, docs: rewrapped });
      return result;
    } catch (error) {
      // Another device may have replaced the key after it was read above; the next round says so.
      if (error instanceof UnreadableDocumentError && (await client.keys()).some((key) => key.keyId !== unlocked.keyId)) continue;
      if (error instanceof AccountError && error.code === 'live_share_present') throw new LiveSharePresentError();
      if (!(error instanceof ConflictError)) throw error;
      if (error.keyId === pending.keyId) return result; // An earlier attempt landed.
      if (error.keyId !== unlocked.keyId || attempt >= 4) throw error;
    }
  }
}

/** Removes an unlock method; the server refuses to remove the last one. */
export async function removeUnlockMethod(client: AccountClient, method: UnlockMethod): Promise<void> {
  const current = (await client.keys()).find((key) => key.method === method);
  if (!current) throw new NoSuchMethodError(method);
  await client.deleteKey(method, current.version, current.keyId);
}

/**
 * Encrypts and saves a document as revision `base + 1` (0 for a new one). A ConflictError means
 * the stored revision moved on; its `current` names it. Creating an id that was deleted earlier
 * continues from the deleted revision, since nothing is there to overwrite. With `keepDeleted`
 * a deleted document is a ConflictError instead, for the person to decide (#616).
 */
export async function saveDocument(client: AccountClient, unlocked: Unlocked, id: string, base: number, document: AccountDocument, keepDeleted = false, liveSaveBack?: LiveAccountGuard, guard?: AccountDispatchGuard): Promise<number> {
  const seal = async (from: number) => {
    await client.put(id, from, unlocked.keyId, await sealForAccount(unlocked, id, from, document), keepDeleted, liveSaveBack, guard);
    return from + 1; // What was sealed, whatever number the server answers (#446).
  };
  try {
    return await seal(base);
  } catch (error) {
    if (!keepDeleted && base === 0 && error instanceof ConflictError && error.current === null && error.deletedRevision !== undefined) return seal(error.deletedRevision);
    throw error;
  }
}

/** A fresh document key, wrapped by the master key, and the document sealed for revision `from + 1`. */
async function sealForAccount(unlocked: Unlocked, id: string, from: number, document: AccountDocument) {
  const documentKey = await generateKey();
  return {
    wrappedKey: await wrapDocumentKey(unlocked.masterKey, documentKey, id),
    sealedTitle: await sealDocument(documentKey, id, from + 1, 'title', document.title),
    content: await sealDocument(documentKey, id, from + 1, 'content', document.content),
  };
}

/**
 * Like saveDocument, but the write replaces only the stored revision whose fingerprint is
 * `fence` (null: any revision `base`), so a save from a history that a database restore
 * discarded is a ConflictError even when the revision number has caught up (#662). Returns the
 * revision sealed and the fingerprint the server gave it, if it gave one.
 */
export async function saveDocumentFenced(client: AccountClient, unlocked: Unlocked, id: string, base: number, document: AccountDocument, keepDeleted: boolean, fence: string | null): Promise<{ revision: number; fingerprint?: string }> {
  const seal = async (from: number, fenced: string | null) => {
    const { fingerprint } = await client.putFenced(id, from, unlocked.keyId, await sealForAccount(unlocked, id, from, document), keepDeleted, fenced);
    return { revision: from + 1, ...(fingerprint ? { fingerprint } : {}) }; // What was sealed (#446).
  };
  try {
    return await seal(base, fence);
  } catch (error) {
    if (!keepDeleted && base === 0 && error instanceof ConflictError && error.current === null && error.deletedRevision !== undefined) return seal(error.deletedRevision, null);
    throw error;
  }
}

/** Opens a stored document, or returns null when there is none. Throws WrongKeyError if it was tampered with. */
export async function openStoredDocument<T = unknown>(client: AccountClient, unlocked: Unlocked, id: string): Promise<(AccountDocument<T> & { revision: number }) | null> {
  const stored = await client.get(id);
  return stored ? decryptStoredDocument<T>(unlocked, id, stored) : null;
}

/** Shared ordinary account decryption for a previously read exact snapshot. */
export async function decryptStoredDocument<T = unknown>(unlocked: Unlocked, id: string, stored: StoredDoc): Promise<AccountDocument<T> & { revision: number }> {
  const documentKey = await unwrapDocumentKey(unlocked.masterKey, stored.wrappedKey, id);
  return {
    revision: stored.revision,
    title: await openDocument<string>(documentKey, id, stored.revision, 'title', stored.sealedTitle),
    content: await openDocument<T>(documentKey, id, stored.revision, 'content', stored.content),
  };
}

/** Lists the account's documents with their titles decrypted. */
export async function listDocuments(client: AccountClient, unlocked: Unlocked): Promise<{ docs: DocumentEntry[]; usedBytes: number; quotaBytes: number | null; liveShareAvailable?: true }> {
  const { docs, usedBytes, quotaBytes, liveShareAvailable } = await client.list();
  const entries = await Promise.all(
    docs.map(async (doc) => {
      const documentKey = await unwrapDocumentKey(unlocked.masterKey, doc.wrappedKey, doc.id);
      return { id: doc.id, revision: doc.revision, size: doc.size, updatedAt: doc.updatedAt, title: await openDocument<string>(documentKey, doc.id, doc.revision, 'title', doc.sealedTitle) };
    }),
  );
  return { docs: entries, usedBytes, quotaBytes, ...(liveShareAvailable === true ? { liveShareAvailable: true as const } : {}) };
}

/** Deletes a stored document at `revision`; a ConflictError means it changed since. */
export async function deleteStoredDocument(client: AccountClient, unlocked: Unlocked, id: string, revision: number): Promise<void> {
  await client.delete(id, revision, unlocked.keyId);
}
