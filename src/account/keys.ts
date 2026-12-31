/**
 * End-to-end keys for documents kept in an account (#435, slice 3). Nothing here talks to a
 * server or touches the DOM: it makes, wraps and unwraps keys, and encrypts documents, so
 * that the server only ever stores ciphertext and wrapped keys.
 *
 * - Every document has its own random document key (DK).
 * - Every user has one random master key (MK) that wraps each DK.
 * - MK is stored only wrapped, once per unlock method: a recovery code, a passkey PRF output,
 *   or a passphrase set before #448, which the app no longer offers. Losing every unlock method loses the documents, by design.
 * - MK and unwrapped document keys are never extractable on the page (#448). Adding an unlock
 *   method opens a stored wrapper again, with an existing secret, to get MK's bytes briefly.
 *
 * Envelopes are versioned JSON-safe objects so the wire format can change later.
 */

const AES = { name: 'AES-GCM', length: 256 } as const;
const IV_BYTES = 12;
const SALT_BYTES = 16;
/** PBKDF2-SHA256 iterations for passphrases (OWASP 2023 guidance); WebCrypto has no Argon2. */
export const PASSPHRASE_ITERATIONS = 600_000;
/** Stored passphrase parameters outside this range are refused: too few is weak, too many would freeze the tab. */
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 10_000_000;
/** Recovery codes carry 160 random bits, written as 32 Crockford base32 characters. */
const RECOVERY_BYTES = 20;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export type UnlockMethod = 'recovery-code' | 'passkey-prf' | 'passphrase';

/**
 * MK wrapped by one unlock method. `iterations` is present for passphrases only; `credential`
 * (the passkey's credential id) and `prfSalt` (what the passkey's PRF is evaluated on) for
 * passkeys only. Neither is secret: the PRF output never leaves the browser.
 */
export interface WrappedMasterKey {
  v: 1;
  method: UnlockMethod;
  salt: string;
  iv: string;
  ct: string;
  iterations?: number;
  credential?: string;
  prfSalt?: string;
}

/** A key or document encrypted with AES-256-GCM. */
export interface Sealed {
  v: 1;
  iv: string;
  ct: string;
}

/** Thrown when a code, passphrase, passkey or key does not open an envelope. */
export class WrongKeyError extends Error {
  constructor() {
    super('This key does not open it');
    this.name = 'WrongKeyError';
  }
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('Not base64url');
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '=='.slice(0, (4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

const random = (length: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(length));

async function seal(key: CryptoKey, plain: Uint8Array<ArrayBuffer>, aad: string): Promise<{ iv: string; ct: string }> {
  const iv = random(IV_BYTES);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) }, key, plain);
  return { iv: toBase64Url(iv), ct: toBase64Url(new Uint8Array(ct)) };
}

async function open(key: CryptoKey, iv: string, ct: string, aad: string): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(iv), additionalData: new TextEncoder().encode(aad) }, key, fromBase64Url(ct));
    return new Uint8Array(plain);
  } catch {
    throw new WrongKeyError();
  }
}

/**
 * A raw 256-bit key that script on the page cannot export (#448): an unwrapped master, document or
 * live key is only ever used to encrypt and decrypt.
 */
async function importRaw(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, AES, false, ['encrypt', 'decrypt']);
}

/**
 * A fresh random document or live key. It is extractable only so that it can be wrapped right
 * away; the session keeps no reference to it, and every later copy is unwrapped non-extractable.
 */
export async function generateKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(AES, true, ['encrypt', 'decrypt']);
}

/** A recovery code to show once: 32 characters in groups of four, e.g. `7K2Q-…`. */
export function generateRecoveryCode(): string {
  const bytes = random(RECOVERY_BYTES);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{4}/g)!.join('-');
}

/** Accepts what people type: any case, spaces or dashes, and O/I/L for 0/1/1. */
export function normalizeRecoveryCode(code: string): string {
  const cleaned = code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!/^[0-9A-HJKMNP-TV-Z]{32}$/.test(cleaned)) throw new WrongKeyError();
  return cleaned;
}

/** The key that wraps MK for one unlock method. High-entropy secrets use HKDF; passphrases PBKDF2. */
async function wrappingKey(method: UnlockMethod, secret: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, iterations?: number): Promise<CryptoKey> {
  const info = new TextEncoder().encode(`typebridge mk-wrap v1 ${method}`);
  if (method === 'passphrase') {
    const base = await crypto.subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iterations ?? PASSPHRASE_ITERATIONS }, base, AES, false, ['encrypt', 'decrypt']);
  }
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info }, base, AES, false, ['encrypt', 'decrypt']);
}

function secretBytes(method: UnlockMethod, secret: string | Uint8Array): Uint8Array<ArrayBuffer> {
  if (method === 'recovery-code') {
    if (typeof secret !== 'string') throw new TypeError('A recovery code is a string');
    return new TextEncoder().encode(normalizeRecoveryCode(secret));
  }
  if (method === 'passphrase') {
    if (typeof secret !== 'string') throw new TypeError('A passphrase is a string');
    if (secret.normalize('NFC').length < 12) throw new RangeError('Use a passphrase of at least 12 characters');
    return new TextEncoder().encode(secret.normalize('NFC'));
  }
  if (!(secret instanceof Uint8Array) || secret.length < 32) throw new TypeError('A passkey PRF output is at least 32 bytes');
  return new Uint8Array(secret);
}

async function wrapRaw(raw: Uint8Array<ArrayBuffer>, method: UnlockMethod, secret: string | Uint8Array): Promise<WrappedMasterKey> {
  const salt = random(SALT_BYTES);
  const iterations = method === 'passphrase' ? PASSPHRASE_ITERATIONS : undefined;
  const key = await wrappingKey(method, secretBytes(method, secret), salt, iterations);
  const sealed = await seal(key, raw, `mk:${method}`);
  return { v: 1, method, salt: toBase64Url(salt), ...sealed, ...(iterations ? { iterations } : {}) };
}

async function openRaw(wrapped: WrappedMasterKey, secret: string | Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  if (wrapped.v !== 1) throw new Error('Unsupported key version');
  if (wrapped.method === 'passphrase' && (!Number.isSafeInteger(wrapped.iterations) || wrapped.iterations! < MIN_ITERATIONS || wrapped.iterations! > MAX_ITERATIONS)) throw new Error('Unsupported key parameters');
  const key = await wrappingKey(wrapped.method, secretBytes(wrapped.method, secret), fromBase64Url(wrapped.salt), wrapped.iterations);
  return open(key, wrapped.iv, wrapped.ct, `mk:${wrapped.method}`);
}

/**
 * A new random master key and its wrapper for the recovery code (#448). The key returned cannot
 * be exported: its raw bytes exist only while the wrapper is made, and are cleared afterwards.
 */
export async function createMasterKey(recoveryCode: string): Promise<{ masterKey: CryptoKey; recovery: WrappedMasterKey }> {
  const raw = random(32);
  try {
    return { recovery: await wrapRaw(raw, 'recovery-code', recoveryCode), masterKey: await importRaw(raw) };
  } finally {
    raw.fill(0);
  }
}

/** Unwrap MK, as a key that cannot be exported; throws WrongKeyError when the secret does not match. */
export async function unwrapMasterKey(wrapped: WrappedMasterKey, secret: string | Uint8Array): Promise<CryptoKey> {
  const raw = await openRaw(wrapped, secret);
  try {
    return await importRaw(raw);
  } finally {
    raw.fill(0);
  }
}

/**
 * A short-lived copy of MK that can be wrapped for another unlock method (#448). Call `drop`
 * as soon as it is no longer needed: it clears the raw bytes, after which `wrap` throws.
 */
export interface MasterKeyCopy {
  wrap(method: UnlockMethod, secret: string | Uint8Array): Promise<WrappedMasterKey>;
  drop(): void;
}

/**
 * Opens a stored wrapper again to wrap MK for another unlock method, since the session's own MK
 * cannot be exported (#448). With `sameAs`, checks that the opened key is that key, by
 * decrypting something it encrypted; throws WrongKeyError when the secret or the key differs.
 */
export async function openMasterKeyCopy(wrapped: WrappedMasterKey, secret: string | Uint8Array, sameAs?: CryptoKey): Promise<MasterKeyCopy> {
  const raw = await openRaw(wrapped, secret);
  try {
    if (sameAs) {
      const probe = random(16);
      const sealed = await seal(sameAs, probe, 'mk:same-key');
      await open(await importRaw(raw), sealed.iv, sealed.ct, 'mk:same-key');
    }
  } catch (error) {
    raw.fill(0);
    throw error;
  }
  let dropped = false;
  return {
    wrap: async (method, newSecret) => {
      if (dropped) throw new Error('This copy of the key was dropped');
      // Its own copy, taken before any await: a drop() while this runs must not wrap cleared bytes.
      const bytes = raw.slice();
      try {
        return await wrapRaw(bytes, method, newSecret);
      } finally {
        bytes.fill(0);
      }
    },
    drop: () => {
      dropped = true;
      raw.fill(0);
    },
  };
}

/** Wrap a document key with MK, bound to the document id so it cannot be moved to another one. */
export async function wrapDocumentKey(masterKey: CryptoKey, documentKey: CryptoKey, documentId: string): Promise<Sealed> {
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', documentKey));
  return { v: 1, ...(await seal(masterKey, raw, `dk:${documentId}`)) };
}

export async function unwrapDocumentKey(masterKey: CryptoKey, wrapped: Sealed, documentId: string): Promise<CryptoKey> {
  if (wrapped.v !== 1) throw new Error('Unsupported key version');
  return importRaw(await open(masterKey, wrapped.iv, wrapped.ct, `dk:${documentId}`));
}

/**
 * Wrap a document key again with another master key (#447), without making it a usable key on
 * the page: the raw bytes exist only between the two operations and are cleared afterwards.
 */
export async function rewrapDocumentKey(fromMasterKey: CryptoKey, toMasterKey: CryptoKey, wrapped: Sealed, documentId: string): Promise<Sealed> {
  if (wrapped.v !== 1) throw new Error('Unsupported key version');
  const raw = await open(fromMasterKey, wrapped.iv, wrapped.ct, `dk:${documentId}`);
  try {
    return { v: 1, ...(await seal(toMasterKey, raw, `dk:${documentId}`)) };
  } finally {
    raw.fill(0);
  }
}

/** Which field of a stored document a ciphertext holds. */
export type DocumentField = 'title' | 'content';

/**
 * Encrypt one field of a document with its DK. Bound to the document id, revision and field, so
 * the server cannot swap documents, relabel a revision or swap the title and content without the
 * browser noticing. It can still serve an older revision whole (its own wrapped key, title and
 * content): nothing here tells the browser which revision is the newest. seen.ts warns when it
 * is older than one this device saw (#446).
 */
export async function sealDocument(documentKey: CryptoKey, documentId: string, revision: number, field: DocumentField, value: unknown): Promise<Sealed> {
  const plain = new TextEncoder().encode(JSON.stringify(value));
  return { v: 1, ...(await seal(documentKey, plain, `doc:${documentId}:${revision}:${field}`)) };
}

export async function openDocument<T = unknown>(documentKey: CryptoKey, documentId: string, revision: number, field: DocumentField, sealed: Sealed): Promise<T> {
  if (sealed.v !== 1) throw new Error('Unsupported document version');
  return JSON.parse(new TextDecoder().decode(await open(documentKey, sealed.iv, sealed.ct, `doc:${documentId}:${revision}:${field}`))) as T;
}

/** Live working-copy keys are separate from private account document keys and bound to an epoch. */
export async function wrapLiveKey(masterKey: CryptoKey, liveKey: CryptoKey, id: string, generation: string, epoch: number, originalId: string): Promise<Sealed> {
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', liveKey));
  return { v: 1, ...(await seal(masterKey, raw, JSON.stringify(['live-share-key-v1', id, generation, epoch, originalId]))) };
}

export async function unwrapLiveKey(masterKey: CryptoKey, id: string, generation: string, epoch: number, originalId: string, wrapped: Sealed): Promise<CryptoKey> {
  if (wrapped.v !== 1) throw new Error('Unsupported live key version');
  return importRaw(await open(masterKey, wrapped.iv, wrapped.ct, JSON.stringify(['live-share-key-v1', id, generation, epoch, originalId])));
}

type LiveDocumentAAD = { id: string; generation: string; revision: number; commitId: string; epoch: number };
const liveAAD = (h: LiveDocumentAAD) => JSON.stringify(['live-share-v1', h.id, h.generation, h.revision, h.commitId, h.epoch]);

export async function sealLiveDocument(key: CryptoKey, identity: LiveDocumentAAD, value: unknown): Promise<Sealed> {
  return { v: 1, ...(await seal(key, new TextEncoder().encode(JSON.stringify(value)), liveAAD(identity))) };
}

export async function openLiveDocument(key: CryptoKey, identity: LiveDocumentAAD, sealed: Sealed): Promise<unknown> {
  if (sealed.v !== 1) throw new Error('Unsupported live document version');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await open(key, sealed.iv, sealed.ct, liveAAD(identity)))) as unknown;
}
