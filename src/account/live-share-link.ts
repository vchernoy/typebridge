/** Disabled #692 route contract. Both secrets are delivered ONLY in the fragment,
 * never query/path, storage or a diagnostic. The token is sent only in the
 * Authorization header; the encryption key never travels to the Worker. Link consumption replaces the
 * current URL before the caller gets ANY capability (including malformed links).
 * Reload requires reopening the original link; future explicit multi-window
 * handoff is a host decision. Browser history before the app boots/clipboard or
 * previously downloaded data are outside the app's erasure guarantees. */
import { fromBase64Url, toBase64Url } from './keys';

const ID = /^[a-f0-9]{32}$/;
const SECRET = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/; // canonical 32-byte base64url
const EPOCH = /^[1-9][0-9]{0,3}$/;
const EDITOR_PATH = /^\/(?:[A-Za-z0-9_-]+\/)*editor\.html$/;

export interface LiveLinkIdentity { id: string; generation: string; epoch: number }

/** Keep secrets in closure fields, so ordinary object enumeration/JSON cannot expose them. */
class LiveLinkCapability {
  readonly identity: LiveLinkIdentity;
  #token: string;
  #key: Uint8Array<ArrayBuffer>;
  constructor(identity: LiveLinkIdentity, token: string, key: string) {
    if (!ID.test(identity.id) || !ID.test(identity.generation) || !Number.isInteger(identity.epoch) || identity.epoch < 1 || identity.epoch > 4096 || !SECRET.test(token) || !SECRET.test(key)) throw new Error('Invalid live capability');
    this.identity = Object.freeze({ ...identity });
    this.#token = token; this.#key = fromBase64Url(key);
  }
  authorization(): string { return 'Live ' + this.#token; }
  async importKey(): Promise<CryptoKey> {
    return crypto.subtle.importKey('raw', this.#key, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
}

export type { LiveLinkCapability };

type LocationParts = Pick<Location, 'pathname' | 'search' | 'hash'>;
type HistoryReplace = Pick<History, 'replaceState'>;
export type LiveLinkRoute = { kind: 'ordinary' } | { kind: 'invalid' | 'missing' | 'scrub_failed' } | { kind: 'live'; capability: LiveLinkCapability };

export function consumeLiveLink(location: LocationParts, history: HistoryReplace): LiveLinkRoute {
  const { pathname, search, hash } = location;
  const marked = new URLSearchParams(search).has('live');
  if (!marked && !hash.startsWith('#live=')) return { kind: 'ordinary' };
  // Refuse ordinary fallback after a live attempt. The sanitized marker survives
  // reload without either secret, so a reload is an explicit missing-link view.
  const validPath = EDITOR_PATH.test(pathname);
  try { history.replaceState(null, '', (validPath ? pathname : '/editor.html') + '?live=1'); }
  catch { return { kind: 'scrub_failed' }; }
  return parseScrubbedLiveLink({ pathname, search, hash });
}

/** Pure parse of captured parts. Caller must first verify the real address
 * was scrubbed. Never call on a live Location before history replacement. */
export function parseScrubbedLiveLink({ pathname, search, hash }: LocationParts): LiveLinkRoute {
  if (!EDITOR_PATH.test(pathname) || search !== '?live=1') return { kind: 'invalid' };
  if (!hash) return { kind: 'missing' };
  const tuple = /^#live=1\.([a-f0-9]{32})\.([a-f0-9]{32})\.([1-9][0-9]{0,3})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(hash);
  if (!tuple || !EPOCH.test(tuple[3]!) || Number(tuple[3]) > 4096 || !SECRET.test(tuple[4]!) || !SECRET.test(tuple[5]!)) return { kind: 'invalid' };
  return { kind: 'live', capability: new LiveLinkCapability({ id: tuple[1]!, generation: tuple[2]!, epoch: Number(tuple[3]) }, tuple[4]!, tuple[5]!) };
}

/** Explicit owner's Share action. Path is a trusted app editor path, not user data. */
export async function liveShareHref(editorPath: string, identity: LiveLinkIdentity, token: string, key: CryptoKey): Promise<string> {
  if (!EDITOR_PATH.test(editorPath)) throw new Error('Invalid live editor path');
  const encodedKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
  // Reuse strict validation; no secret in any thrown error.
  const checked = new LiveLinkCapability(identity, token, encodedKey);
  const { id, generation, epoch } = checked.identity;
  return `${editorPath}?live=1#live=1.${id}.${generation}.${epoch}.${token}.${encodedKey}`;
}

export function newLiveToken(): string { return toBase64Url(crypto.getRandomValues(new Uint8Array(32))); }
export function newLiveId(): string { return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''); }
export async function liveTokenHash(token: string): Promise<string> {
  if (!SECRET.test(token)) throw new Error('Invalid live capability');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}
