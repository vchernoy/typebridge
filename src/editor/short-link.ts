/**
 * Very short share links (#425): an encrypted copy of a compact `3.` share payload is uploaded to
 * the short-link API (server/), and the link `/s/#<id>.<key>` carries only its id and key.
 * The key is made in the browser and stays in the fragment, which browsers never send to a
 * server, so the server stores ciphertext it cannot read.
 *
 * Blob: version byte (1) ‖ 12-byte IV ‖ AES-GCM-128 ciphertext of the payload's bytes. The
 * plaintext is exactly the base64url-decoded part of a `3.` payload, so opening a short link
 * reuses every check of decodeSharePayload. Nothing here runs unless someone asks for a short
 * link or opens one.
 */

export const SHORT_BLOB_VERSION = 1;
const IV_BYTES = 12;
const KEY_BYTES = 16;
const TAG_BYTES = 16;
const ID_PATTERN = /^[0-9A-Za-z]{10}$/;
const KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/;
/** localStorage key for the site owner's key (the owner may make links that never expire). */
export const OWNER_KEY_STORAGE = 'typebridge.shortLinkOwnerKey.v1';
/** localStorage key for the short links made in this browser: delete tokens and, unless private, the links themselves. */
export const CREATED_SHORT_LINKS_STORAGE = 'typebridge.shortLinks.v1';

/** Expiry choices for everyone, in days; must match FREE_EXPIRY_DAYS on the server. */
export const FREE_EXPIRY_DAYS = [1, 3, 7] as const;
export const DEFAULT_EXPIRY_DAYS = 3;
export type ShortExpiry = number | 'never';

/** The API base, e.g. https://api.typebridge.net/api/v1. Empty until the API is deployed: then no short-link UI is shown. */
export const SHORT_LINK_API: string = (import.meta.env.VITE_SHORT_LINK_API as string | undefined) ?? '';

/**
 * Where links with a public preview point (#514): the short-link Worker's /p/<id> page, which
 * shows the preview to crawlers and sends browsers on to /s/. VITE_SHORT_LINK_PREVIEW_BASE may
 * name another host for it; otherwise it is the API's own origin.
 */
export const SHORT_LINK_PREVIEW_BASE: string = (import.meta.env.VITE_SHORT_LINK_PREVIEW_BASE as string | undefined) || previewBaseFor(SHORT_LINK_API);

export function previewBaseFor(api: string): string {
  try {
    return api ? new URL('/p/', api).href : '';
  } catch {
    return '';
  }
}

/** Longest public preview title and description, in characters (the server's limits, #514). */
export const PREVIEW_TITLE_MAX = 120;
export const PREVIEW_DESCRIPTION_MAX = 200;
export type LinkPreviewText = { title: string; description: string };

export function shortLinksAvailable(api = SHORT_LINK_API): boolean {
  return api !== '';
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) return undefined;
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

async function importKey(raw: Uint8Array<ArrayBuffer>, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, [usage]);
}

/** Encrypts with a fresh random key; returns the blob and the key for the link. */
export async function encryptShort(plain: Uint8Array<ArrayBuffer>): Promise<{ blob: Uint8Array<ArrayBuffer>; key: string }> {
  const raw = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await importKey(raw, 'encrypt'), plain));
  const blob = new Uint8Array(1 + IV_BYTES + sealed.length);
  blob[0] = SHORT_BLOB_VERSION;
  blob.set(iv, 1);
  blob.set(sealed, 1 + IV_BYTES);
  return { blob, key: toBase64Url(raw) };
}

export type DecryptFailure = 'version' | 'damaged';

/** Decrypts a blob; a wrong key and a tampered blob both fail AES-GCM authentication ('damaged'). */
export async function decryptShort(blob: Uint8Array<ArrayBuffer>, key: string): Promise<Uint8Array<ArrayBuffer> | DecryptFailure> {
  if (blob.length < 1 + IV_BYTES + TAG_BYTES) return 'damaged';
  if (blob[0] !== SHORT_BLOB_VERSION) return 'version';
  const raw = KEY_PATTERN.test(key) ? fromBase64Url(key) : undefined;
  if (!raw || raw.length !== KEY_BYTES) return 'damaged';
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: blob.slice(1, 1 + IV_BYTES) }, await importKey(raw, 'decrypt'), blob.slice(1 + IV_BYTES));
    return new Uint8Array(plain);
  } catch {
    return 'damaged';
  }
}

/** `#<id>.<key>` → its parts, or undefined when the fragment is not a short link. */
export function parseShortFragment(hash: string): { id: string; key: string } | undefined {
  const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
  const dot = fragment.indexOf('.');
  if (dot < 0) return undefined;
  const id = fragment.slice(0, dot);
  const key = fragment.slice(dot + 1);
  return ID_PATTERN.test(id) && KEY_PATTERN.test(key) ? { id, key } : undefined;
}

/** The short link for the site root `base`. */
export function shortUrl(base: string, id: string, key: string): string {
  const url = new URL('s/', base);
  url.hash = `${id}.${key}`;
  return url.toString();
}

export type CreateFailure = 'not-compact' | 'too-large' | 'rate-limited' | 'daily-limit' | 'owner-key' | 'signed-out' | 'expiry' | 'preview' | 'offline' | 'failed';
export type CreatedShort = { ok: true; url: string; id: string; deleteToken: string; expiresAt: number | null };

type Fetch = typeof fetch;

/**
 * Uploads an encrypted copy of a `3.` share payload. Only called on an explicit Short link action.
 * `ownerKey`, or a `sessionToken` of a user on the owner plan (#435), allows expiries beyond the
 * free ones. Callers send a session token only for such an expiry, so free links stay anonymous.
 */
export async function createShortLink(
  options: { payload: string; base: string; expires: ShortExpiry; ownerKey?: string; sessionToken?: string; api?: string; preview?: LinkPreviewText; previewBase?: string },
  fetchImpl: Fetch = fetch,
): Promise<CreatedShort | { ok: false; reason: CreateFailure }> {
  const api = options.api ?? SHORT_LINK_API;
  if (!options.payload.startsWith('3.')) return { ok: false, reason: 'not-compact' };
  const plain = fromBase64Url(options.payload.slice(2));
  if (!plain || plain.length === 0) return { ok: false, reason: 'not-compact' };
  const { blob, key } = await encryptShort(plain);
  const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
  const bearer = options.ownerKey || options.sessionToken;
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  let response: Response;
  try {
    const query = new URLSearchParams({ expires: String(options.expires) });
    // Public by the author's choice (#514): plain text the server stores and shows to crawlers.
    if (options.preview) {
      query.set('previewTitle', options.preview.title);
      if (options.preview.description) query.set('previewDescription', options.preview.description);
    }
    response = await fetchImpl(`${api}/s?${query.toString()}`, {
      method: 'POST',
      body: blob,
      headers,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    return { ok: false, reason: 'offline' };
  }
  if (response.status === 413) return { ok: false, reason: 'too-large' };
  if (response.status === 429) return { ok: false, reason: 'rate-limited' };
  if (response.status === 403 && options.preview) {
    const error = await response.clone().json().then((body: { error?: string }) => body.error, () => undefined);
    if (error === 'preview_not_allowed') return { ok: false, reason: 'preview' };
  }
  if (response.status === 401 || response.status === 403) return { ok: false, reason: options.ownerKey ? 'owner-key' : options.sessionToken ? 'signed-out' : 'failed' };
  if (response.status === 400) {
    const error = await response.json().then((body: { error?: string }) => body.error, () => undefined);
    return { ok: false, reason: error === 'expiry_not_allowed' || error === 'bad_expiry' ? 'expiry' : error === 'bad_preview' ? 'preview' : 'failed' };
  }
  if (response.status === 503) {
    const error = await response.json().then((body: { error?: string }) => body.error, () => undefined);
    return { ok: false, reason: error === 'daily_limit' ? 'daily-limit' : 'failed' };
  }
  if (response.status !== 201) return { ok: false, reason: 'failed' };
  const body = (await response.json().catch(() => undefined)) as { id?: unknown; deleteToken?: unknown; expiresAt?: unknown } | undefined;
  if (!body || typeof body.id !== 'string' || !ID_PATTERN.test(body.id) || typeof body.deleteToken !== 'string') return { ok: false, reason: 'failed' };
  const expiresAt = typeof body.expiresAt === 'number' ? body.expiresAt : null;
  const previewBase = options.previewBase ?? SHORT_LINK_PREVIEW_BASE;
  // A link with a preview opens /p/<id> first; the key stays in the fragment either way.
  const url = options.preview && previewBase ? `${previewBase}${body.id}#${key}` : shortUrl(options.base, body.id, key);
  return { ok: true, url, id: body.id, deleteToken: body.deleteToken, expiresAt };
}

/**
 * Changes a link's expiry (owner only: the owner key or an owner-plan session token). A preview link
 * with a long expiry is made for one day first and extended only once its delete token is kept (#521).
 * A failure is `unknown` when the server may still have applied the change: no answer arrived (the
 * reply may have been lost after the change was made) or it was a server error. A 4xx answer is a
 * refusal: the expiry did not change.
 */
export async function setShortLinkExpiry(
  id: string,
  expires: ShortExpiry,
  options: { bearer: string; api?: string },
  fetchImpl: Fetch = fetch,
): Promise<{ ok: true; expiresAt: number | null } | { ok: false; unknown: boolean }> {
  const api = options.api ?? SHORT_LINK_API;
  if (!api || !ID_PATTERN.test(id)) return { ok: false, unknown: false };
  let response: Response;
  try {
    response = await fetchImpl(`${api}/s/${id}?expires=${encodeURIComponent(String(expires))}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${options.bearer}` },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    return { ok: false, unknown: true };
  }
  if (response.status !== 200) return { ok: false, unknown: response.status < 400 || response.status >= 500 };
  const body = (await response.json().catch(() => undefined)) as { expiresAt?: unknown } | undefined;
  return { ok: true, expiresAt: typeof body?.expiresAt === 'number' ? body.expiresAt : null };
}

/** Uploads the link's preview card (#514); the delete token shows this browser made the link. */
export async function uploadPreviewImage(id: string, deleteToken: string, png: Blob, options: { api?: string } = {}, fetchImpl: Fetch = fetch): Promise<boolean> {
  const api = options.api ?? SHORT_LINK_API;
  if (!api || !ID_PATTERN.test(id)) return false;
  try {
    // Bytes, not the Blob: some engines drop a Blob body on the way (seen with WebKit in tests).
    const body = new Uint8Array(await png.arrayBuffer());
    const response = await fetchImpl(`${api}/s/${id}/preview-image`, {
      method: 'PUT',
      body,
      headers: { 'Content-Type': 'image/png', 'X-Delete-Token': deleteToken },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    return response.status === 204;
  } catch {
    return false;
  }
}

export type OpenFailure = 'missing' | 'expired' | 'offline' | 'version' | 'damaged' | 'failed';

/** Fetches and decrypts a short link; resolves to the `3.` payload it carries. */
export async function openShortLink(
  link: { id: string; key: string },
  options: { api?: string } = {},
  fetchImpl: Fetch = fetch,
): Promise<{ ok: true; payload: string; expiresAt: number | null } | { ok: false; reason: OpenFailure }> {
  const api = options.api ?? SHORT_LINK_API;
  if (!api) return { ok: false, reason: 'failed' };
  let response: Response;
  try {
    response = await fetchImpl(`${api}/s/${link.id}`, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
  } catch {
    return { ok: false, reason: 'offline' };
  }
  if (response.status === 404) return { ok: false, reason: 'missing' };
  if (response.status === 410) return { ok: false, reason: 'expired' };
  if (response.status !== 200) return { ok: false, reason: 'failed' };
  let body: ArrayBuffer;
  try {
    body = await response.arrayBuffer();
  } catch {
    return { ok: false, reason: 'offline' }; // The connection dropped while the blob was downloading.
  }
  const plain = await decryptShort(new Uint8Array(body), link.key);
  if (typeof plain === 'string') return { ok: false, reason: plain };
  // No X-Expires-At means the link never expires; an unreadable value is treated the same way.
  const header = response.headers.get('X-Expires-At');
  const expiresAt = header !== null && /^[0-9]{1,16}$/.test(header) ? Number(header) : null;
  return { ok: true, payload: `3.${toBase64Url(plain)}`, expiresAt };
}

/** sessionStorage key: the short link this tab last opened, for the reading page's Share (#425). */
export const OPENED_SHORT_STORAGE = 'typebridge.openedShortLink.v1';
export type OpenedShortLink = { url: string; payload: string; expiresAt: number | null };

/** Remembers, for this tab only, which short link carried `payload`. */
export function rememberOpenedShort(record: OpenedShortLink, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? globalThis.sessionStorage).setItem(OPENED_SHORT_STORAGE, JSON.stringify(record));
  } catch {
    /* Without storage, Share simply offers new links. */
  }
}

/** The short link this tab opened, if it carried exactly `payload` and has not expired. */
export function openedShortFor(payload: string | undefined, now = Date.now(), storage?: Pick<Storage, 'getItem'>): OpenedShortLink | undefined {
  if (!payload) return undefined;
  try {
    const record = JSON.parse((storage ?? globalThis.sessionStorage).getItem(OPENED_SHORT_STORAGE) ?? 'null') as Partial<OpenedShortLink> | null;
    if (!record || record.payload !== payload || typeof record.url !== 'string') return undefined;
    if (record.expiresAt !== null && (typeof record.expiresAt !== 'number' || record.expiresAt <= now)) return undefined;
    const url = new URL(record.url);
    const origin = globalThis.location?.origin;
    if ((origin && url.origin !== origin) || url.pathname !== '/s/' || !parseShortFragment(url.hash)) return undefined;
    return { url: url.toString(), payload, expiresAt: record.expiresAt };
  } catch {
    return undefined;
  }
}

/** Deletes a short link made in this browser. */
export async function deleteShortLink(id: string, deleteToken: string, options: { api?: string; keepalive?: boolean } = {}, fetchImpl: Fetch = fetch): Promise<boolean> {
  return (await deleteShortLinkStatus(id, deleteToken, options, fetchImpl)) === 204;
}

async function deleteShortLinkStatus(id: string, deleteToken: string, options: { api?: string; keepalive?: boolean }, fetchImpl: Fetch): Promise<number> {
  try {
    const response = await fetchImpl(`${options.api ?? SHORT_LINK_API}/s/${id}`, {
      method: 'DELETE',
      headers: { 'X-Delete-Token': deleteToken },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      ...(options.keepalive ? { keepalive: true } : {}),
    });
    return response.status;
  } catch {
    return 0;
  }
}

/**
 * Deletes a short link listed in Documents → Shared by me (#521 review): 'gone' when the server no
 * longer has it (it expired and was cleaned up, or was deleted elsewhere). The token is the one the
 * server issued for this id, so its 403 'forbidden' can only mean the id is unknown now. A listed
 * record whose expiry could not be confirmed may outlive its link, and Delete must not fail forever.
 */
export async function deleteCreatedShortLink(id: string, deleteToken: string, options: { api?: string } = {}, fetchImpl: Fetch = fetch): Promise<'deleted' | 'gone' | 'failed'> {
  return deleteWithToken(`s/${id}`, deleteToken, options, fetchImpl);
}

/**
 * Removes the public preview of a listed link and keeps the link (#514): 'deleted' also when it had
 * no preview any more, 'gone' when the server no longer has the link, as for deleting it. A server
 * from before this feature answers 404, which is 'failed'.
 */
export async function removeShortLinkPreview(id: string, deleteToken: string, options: { api?: string } = {}, fetchImpl: Fetch = fetch): Promise<'deleted' | 'gone' | 'failed'> {
  return deleteWithToken(`s/${id}/preview`, deleteToken, options, fetchImpl);
}

async function deleteWithToken(path: string, deleteToken: string, options: { api?: string }, fetchImpl: Fetch): Promise<'deleted' | 'gone' | 'failed'> {
  try {
    const response = await fetchImpl(`${options.api ?? SHORT_LINK_API}/${path}`, {
      method: 'DELETE',
      headers: { 'X-Delete-Token': deleteToken },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (response.status === 204) return 'deleted';
    if (response.status !== 403) return 'failed';
    const error = await response.json().then((body: { error?: string }) => body.error, () => undefined);
    return error === 'forbidden' ? 'gone' : 'failed';
  } catch {
    return 'failed';
  }
}

/**
 * Deletes a link whose delete token this browser could not keep (#521), trying again after a
 * failure. A 403 after an earlier attempt (`attempted`: one was made before this call) means that
 * attempt reached the server and the link is gone (the server does not tell an unknown id from a
 * wrong token).
 */
export async function discardShortLink(
  id: string,
  deleteToken: string,
  options: { api?: string; waits?: number[]; attempted?: boolean } = {},
  fetchImpl: Fetch = fetch,
): Promise<boolean> {
  const waits = options.waits ?? [500, 2000];
  for (let attempt = 0; ; attempt++) {
    const status = await deleteShortLinkStatus(id, deleteToken, options, fetchImpl);
    if (status === 204 || ((attempt > 0 || options.attempted) && status === 403)) return true;
    if (attempt >= waits.length) return false;
    await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
  }
}

/** Links to delete whose tokens exist only in this page's memory (#521); see keepDiscarding. */
const pendingDiscards = new Map<string, string>();
let discardingOnHide = false;

/**
 * Deletes an unkept link, and if that fails keeps trying while this page lives: again whenever
 * retryPendingDiscards runs, and once more as the page is closed. Resolves true once it is gone.
 */
export async function keepDiscarding(id: string, deleteToken: string, options: { waits?: number[] } = {}, fetchImpl: Fetch = fetch): Promise<boolean> {
  pendingDiscards.set(id, deleteToken);
  if (!discardingOnHide && typeof addEventListener === 'function') {
    discardingOnHide = true;
    // keepalive lets the request outlive the page.
    addEventListener('pagehide', () => {
      for (const [pendingId, token] of pendingDiscards) void deleteShortLink(pendingId, token, { keepalive: true }, fetchImpl);
    });
  }
  const gone = await discardShortLink(id, deleteToken, options, fetchImpl);
  if (gone) pendingDiscards.delete(id);
  return gone;
}

/**
 * Tries the pending deletions again; resolves to how many links are still waiting. Every pending id
 * had a delete attempt already (keepDiscarding), so a 403 now means an earlier one deleted it and
 * only its reply was lost (#521 review).
 */
export async function retryPendingDiscards(fetchImpl: Fetch = fetch): Promise<number> {
  for (const [id, token] of [...pendingDiscards]) {
    if (await discardShortLink(id, token, { waits: [], attempted: true }, fetchImpl)) pendingDiscards.delete(id);
  }
  return pendingDiscards.size;
}

/**
 * Whether this browser can keep the delete tokens of links made here (#521): a public preview is
 * offered only then, so its link can always be deleted later from Documents → Shared by me.
 */
export function canKeepCreatedShortLinks(storage?: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  try {
    const target = storage ?? siteStorage();
    if (!target) return false;
    // Writes the list back as it is: the same write that keeping a token needs.
    target.setItem(CREATED_SHORT_LINKS_STORAGE, target.getItem(CREATED_SHORT_LINKS_STORAGE) ?? '[]');
    return true;
  } catch {
    return false;
  }
}

/** Site storage, or undefined when the browser refuses access (reading the property can throw). */
function siteStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function readOwnerKey(storage?: Pick<Storage, 'getItem'>): string {
  try {
    return (storage ?? siteStorage())?.getItem(OWNER_KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export function writeOwnerKey(value: string, storage?: Pick<Storage, 'setItem' | 'removeItem'>): boolean {
  try {
    const target = storage ?? siteStorage();
    if (!target) return false;
    if (value === '') target.removeItem(OWNER_KEY_STORAGE);
    else target.setItem(OWNER_KEY_STORAGE, value);
    return true;
  } catch {
    return false;
  }
}

/**
 * `expiryUnconfirmed`: the link's expiry was being extended and the outcome is not known (#521
 * review). Such a record keeps `expiresAt: null`, so it stays listed and is never pruned while the
 * link might still exist.
 * `previewTitle`: the title of its public preview (#514), or '' when it has one whose title is not
 * kept. `noPreview`: it has none. A record with neither was made before these were kept, so the link
 * may have a preview (#622).
 * `url` (with the key), `title` and `documentId` let the link be copied again (#568). They stay in
 * this browser, and are absent for private documents, for links made before they were kept, after
 * local or saved data was cleared, and when storage was too full for them.
 */
export type CreatedShortLink = {
  id: string; deleteToken: string; expiresAt: number | null; createdAt: number; expiryUnconfirmed?: true; previewTitle?: string; noPreview?: true;
  url?: string; title?: string; documentId?: string;
};

function isRecord(item: unknown): item is CreatedShortLink {
  if (!item || typeof item !== 'object') return false;
  const record = item as Record<string, unknown>;
  return typeof record.id === 'string' && /^[0-9A-Za-z]{10}$/.test(record.id) && typeof record.deleteToken === 'string'
    && (record.expiresAt === null || typeof record.expiresAt === 'number') && typeof record.createdAt === 'number'
    && (record.expiryUnconfirmed === undefined || record.expiryUnconfirmed === true)
    && (record.previewTitle === undefined || typeof record.previewTitle === 'string')
    && (record.noPreview === undefined || record.noPreview === true)
    && [record.url, record.title, record.documentId].every((text) => text === undefined || typeof text === 'string');
}

/** The record without anything the document can be opened or recognized by; the link can still be deleted. */
function withoutLink({ id, deleteToken, expiresAt, createdAt, expiryUnconfirmed, previewTitle, noPreview }: CreatedShortLink): CreatedShortLink {
  return {
    id, deleteToken, expiresAt, createdAt,
    ...(expiryUnconfirmed ? { expiryUnconfirmed } : {}), ...(previewTitle === undefined ? {} : { previewTitle: '' }), ...(noPreview ? { noPreview } : {}),
  };
}

/**
 * Short links made in this browser that have not expired by `now`, newest first. Reading the list
 * erases the expired ones from storage (#568).
 */
export function listCreatedShortLinks(now = Date.now(), storage?: Pick<Storage, 'getItem' | 'setItem'>): CreatedShortLink[] {
  try {
    const target = storage ?? siteStorage();
    const raw = target?.getItem(CREATED_SHORT_LINKS_STORAGE);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    const list: unknown[] = Array.isArray(parsed) ? parsed : [];
    const current = list.filter((item) => !isRecord(item) || item.expiresAt === null || item.expiresAt > now);
    if (current.length < list.length) {
      try { target?.setItem(CREATED_SHORT_LINKS_STORAGE, JSON.stringify(current)); } catch { /* Erased on a later read. */ }
    }
    return current.filter(isRecord).sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

/**
 * Keeps the delete token of a link made here, so it can be deleted later, and the link itself when
 * the record has it. A record kept again after its link was cleared stays without it. When storage
 * is too full for the link and title, the record is kept without them, so that Delete still works.
 */
export function rememberCreatedShortLink(record: CreatedShortLink, storage?: Pick<Storage, 'getItem' | 'setItem'>): boolean {
  try {
    const target = storage ?? siteStorage();
    if (!target) return false;
    const listed = listCreatedShortLinks(record.createdAt, target);
    const cleared = listed.some((item) => item.id === record.id && item.url === undefined);
    const keep = (item: CreatedShortLink): void => target.setItem(CREATED_SHORT_LINKS_STORAGE, JSON.stringify([...listed.filter((other) => other.id !== record.id), item]));
    if (cleared || record.url === undefined) keep(cleared ? withoutLink(record) : record);
    else try { keep(record); } catch { keep(withoutLink(record)); }
    return true;
  } catch {
    return false;
  }
}

/**
 * Clear local data, or with `documentId` Clear saved data: erases the links, their keys and titles
 * and keeps what Delete needs (#568). Throws when storage refuses, so the clear is reported as
 * incomplete. A list that cannot be read is removed: nothing in it could be shown or deleted.
 */
export function clearCreatedShortLinkText(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, documentId?: string): void {
  const raw = storage.getItem(CREATED_SHORT_LINKS_STORAGE);
  if (raw === null) return;
  let list: unknown;
  try { list = JSON.parse(raw); } catch { /* Removed below. */ }
  if (!Array.isArray(list)) { storage.removeItem(CREATED_SHORT_LINKS_STORAGE); return; }
  const kept = list.flatMap((item: unknown) => {
    if (!isRecord(item)) return documentId === undefined ? [] : [item];
    return documentId === undefined || item.documentId === documentId ? [withoutLink(item)] : [item];
  });
  const value = JSON.stringify(kept);
  if (value !== raw) storage.setItem(CREATED_SHORT_LINKS_STORAGE, value);
}

export function forgetCreatedShortLink(id: string, storage?: Pick<Storage, 'getItem' | 'setItem'>): void {
  rewriteCreatedShortLink(id, () => [], storage);
}

/** Notes that a listed link has no public preview any more; the link stays listed. */
export function forgetShortLinkPreview(id: string, storage?: Pick<Storage, 'getItem' | 'setItem'>): void {
  rewriteCreatedShortLink(id, (record) => [{ ...record, previewTitle: undefined, noPreview: true }], storage);
}

function rewriteCreatedShortLink(id: string, change: (record: CreatedShortLink) => CreatedShortLink[], storage?: Pick<Storage, 'getItem' | 'setItem'>): void {
  try {
    const target = storage ?? siteStorage();
    if (!target) return;
    const raw = target.getItem(CREATED_SHORT_LINKS_STORAGE);
    const list: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(list)) target.setItem(CREATED_SHORT_LINKS_STORAGE, JSON.stringify(list.flatMap((item) => (isRecord(item) && item.id === id ? change(item) : [item as unknown]))));
  } catch {
    /* Nothing to change. */
  }
}
