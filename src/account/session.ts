/**
 * Account operations on top of the API client and the key model (#435): set up the master key,
 * unlock it, manage unlock methods, and save, open and list encrypted documents. The master key
 * exists only in memory here; the server sees wrapped keys and ciphertext only.
 */
import { AccountClient, ConflictError, type LiveAccountGuard, type StoredDoc, type AccountDispatchGuard } from './client';
import {
  generateKey,
  generateRecoveryCode,
  openDocument,
  sealDocument,
  unwrapDocumentKey,
  unwrapMasterKey,
  wrapDocumentKey,
  wrapMasterKey,
  WrongKeyError,
  type UnlockMethod,
} from './keys';
import type { PasskeyProvider } from './passkey';

/** The unlocked master key and its id, which every unlock method of the account shares. */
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
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `mk_${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

export async function accountState(client: AccountClient): Promise<AccountState> {
  const keys = await client.keys();
  return { setUp: keys.length > 0, methods: keys.map((key) => key.method) };
}

/** A master key and recovery code made in the browser but not stored yet. */
export interface PendingSetUp extends Unlocked {
  recoveryCode: string;
}

/**
 * Makes the master key and its recovery code without storing anything. Show the code, keep the
 * result until `commitSetUp` succeeds, and retry with the same result if it fails: a write whose
 * answer was lost may have stored this key, and only this code opens it.
 */
export async function prepareSetUp(): Promise<PendingSetUp> {
  return { masterKey: await generateKey(), keyId: newKeyId(), recoveryCode: generateRecoveryCode() };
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
    await client.putKey(await wrapMasterKey(pending.masterKey, 'recovery-code', pending.recoveryCode), pending.keyId, 0);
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
 * Adds an unlock method, or replaces the one already there. The app no longer sets a passphrase
 * (#448); accounts that have one keep it until it is removed.
 */
export async function setUnlockMethod(client: AccountClient, unlocked: Unlocked, method: UnlockMethod, secret: string | Uint8Array): Promise<void> {
  const wrapped = await wrapMasterKey(unlocked.masterKey, method, secret);
  const current = (await client.keys()).find((key) => key.method === method);
  await client.putKey(wrapped, unlocked.keyId, current?.version ?? 0);
}

/**
 * Adds a passkey as an unlock method, or replaces the one there. Its credential id and PRF salt
 * are stored beside the wrapped key so any device the passkey reaches can unlock.
 */
export async function setPasskey(client: AccountClient, unlocked: Unlocked, passkeys: PasskeyProvider): Promise<void> {
  const created = await passkeys.create();
  const wrapped = { ...(await wrapMasterKey(unlocked.masterKey, 'passkey-prf', created.secret)), credential: created.credential, prfSalt: created.prfSalt };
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

/**
 * Replaces the server's recovery wrapper; old wrapper copies are not revoked (#447). Make the code with
 * generateRecoveryCode and show it before calling, and keep it if this fails: a write whose
 * answer was lost may already have replaced the old code.
 */
export async function replaceRecoveryCode(client: AccountClient, unlocked: Unlocked, recoveryCode: string): Promise<string> {
  await setUnlockMethod(client, unlocked, 'recovery-code', recoveryCode);
  return recoveryCode;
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
