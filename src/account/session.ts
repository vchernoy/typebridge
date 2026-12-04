/**
 * Account operations on top of the API client and the key model (#435): set up the master key,
 * unlock it, manage unlock methods, and save, open and list encrypted documents. The master key
 * exists only in memory here; the server sees wrapped keys and ciphertext only.
 */
import { AccountClient, ConflictError } from './client';
import {
  generateKey,
  generateRecoveryCode,
  openDocument,
  sealDocument,
  unwrapDocumentKey,
  unwrapMasterKey,
  wrapDocumentKey,
  wrapMasterKey,
  type UnlockMethod,
} from './keys';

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

/**
 * First set-up: makes the master key and a recovery code, and stores the key wrapped by the code.
 * Show the code once; it is the only way back in until another unlock method is added. If
 * another device set the account up first, throws AlreadySetUpError and stores nothing.
 */
export async function setUpAccount(client: AccountClient): Promise<Unlocked & { recoveryCode: string }> {
  if ((await client.keys()).length > 0) throw new AlreadySetUpError();
  const masterKey = await generateKey();
  const keyId = newKeyId();
  const recoveryCode = generateRecoveryCode();
  try {
    await client.putKey(await wrapMasterKey(masterKey, 'recovery-code', recoveryCode), keyId, 0);
  } catch (error) {
    if (error instanceof ConflictError) throw new AlreadySetUpError();
    throw error;
  }
  return { masterKey, keyId, recoveryCode };
}

/** Unlocks with a recovery code, passphrase or passkey PRF output; throws WrongKeyError when it does not match. */
export async function unlock(client: AccountClient, method: UnlockMethod, secret: string | Uint8Array): Promise<Unlocked> {
  const stored = (await client.keys()).find((key) => key.method === method);
  if (!stored) throw new NoSuchMethodError(method);
  return { masterKey: await unwrapMasterKey(stored.wrapped, secret), keyId: stored.keyId };
}

/** Adds an unlock method, or replaces the one already there (a new passphrase or passkey). */
export async function setUnlockMethod(client: AccountClient, unlocked: Unlocked, method: UnlockMethod, secret: string | Uint8Array): Promise<void> {
  const wrapped = await wrapMasterKey(unlocked.masterKey, method, secret);
  const current = (await client.keys()).find((key) => key.method === method);
  await client.putKey(wrapped, unlocked.keyId, current?.version ?? 0);
}

/** Replaces the recovery code; the old one stops working. Show the new one once. */
export async function replaceRecoveryCode(client: AccountClient, unlocked: Unlocked): Promise<string> {
  const recoveryCode = generateRecoveryCode();
  await setUnlockMethod(client, unlocked, 'recovery-code', recoveryCode);
  return recoveryCode;
}

/** Removes an unlock method; the server refuses to remove the last one. */
export async function removeUnlockMethod(client: AccountClient, method: UnlockMethod): Promise<void> {
  const current = (await client.keys()).find((key) => key.method === method);
  if (!current) throw new NoSuchMethodError(method);
  await client.deleteKey(method, current.version);
}

/**
 * Encrypts and saves a document as revision `base + 1` (0 for a new one). A ConflictError means
 * the stored revision moved on; its `current` names it. Creating an id that was deleted earlier
 * continues from the deleted revision, since nothing is there to overwrite.
 */
export async function saveDocument(client: AccountClient, unlocked: Unlocked, id: string, base: number, document: AccountDocument): Promise<number> {
  const seal = async (from: number) => {
    const documentKey = await generateKey();
    return client.put(id, from, {
      wrappedKey: await wrapDocumentKey(unlocked.masterKey, documentKey, id),
      sealedTitle: await sealDocument(documentKey, id, from + 1, 'title', document.title),
      content: await sealDocument(documentKey, id, from + 1, 'content', document.content),
    });
  };
  try {
    return await seal(base);
  } catch (error) {
    if (base === 0 && error instanceof ConflictError && error.current === null && error.deletedRevision !== undefined) return seal(error.deletedRevision);
    throw error;
  }
}

/** Opens a stored document, or returns null when there is none. Throws WrongKeyError if it was tampered with. */
export async function openStoredDocument<T = unknown>(client: AccountClient, unlocked: Unlocked, id: string): Promise<(AccountDocument<T> & { revision: number }) | null> {
  const stored = await client.get(id);
  if (!stored) return null;
  const documentKey = await unwrapDocumentKey(unlocked.masterKey, stored.wrappedKey, id);
  return {
    revision: stored.revision,
    title: await openDocument<string>(documentKey, id, stored.revision, 'title', stored.sealedTitle),
    content: await openDocument<T>(documentKey, id, stored.revision, 'content', stored.content),
  };
}

/** Lists the account's documents with their titles decrypted. */
export async function listDocuments(client: AccountClient, unlocked: Unlocked): Promise<{ docs: DocumentEntry[]; usedBytes: number; quotaBytes: number | null }> {
  const { docs, usedBytes, quotaBytes } = await client.list();
  const entries = await Promise.all(
    docs.map(async (doc) => {
      const documentKey = await unwrapDocumentKey(unlocked.masterKey, doc.wrappedKey, doc.id);
      return { id: doc.id, revision: doc.revision, size: doc.size, updatedAt: doc.updatedAt, title: await openDocument<string>(documentKey, doc.id, doc.revision, 'title', doc.sealedTitle) };
    }),
  );
  return { docs: entries, usedBytes, quotaBytes };
}

/** Deletes a stored document at `revision`; a ConflictError means it changed since. */
export async function deleteStoredDocument(client: AccountClient, id: string, revision: number): Promise<void> {
  await client.delete(id, revision);
}
