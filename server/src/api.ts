/**
 * Short-link API (#425): stores encrypted blobs and never sees a key.
 *
 *   POST   /api/v1/s?expires=<days>|never   body: the blob    → 201 {id, deleteToken, expiresAt}
 *   GET    /api/v1/s/<id>                                    → 200 the blob
 *   DELETE /api/v1/s/<id>   X-Delete-Token: <token>          → 204
 *   PATCH  /api/v1/s/<id>?expires=<days>|never  owner only   → 200 {expiresAt}
 *   PUT    /api/v1/s/<id>/preview-image   X-Delete-Token     body: 1200×630 PNG → 204   (#514)
 *   DELETE /api/v1/s/<id>/preview   X-Delete-Token           → 204, the link itself stays   (#514)
 *   GET    /p/<id>                                           → 200 HTML link-preview page (#514)
 *   GET    /p/<id>/og.png                                    → 200 the preview image, or 302 the generic one
 *   GET    /api/v1/me      Authorization: Bearer <session JWT>
 *                          → 200 {userId, plan, shortLinkExpiries}   (#435, invite-only)
 *   …      /api/v1/account/…  signed-in account storage, see account-api.ts         (#435)
 *
 * The owner may create and change links beyond the free expiries in two ways, both as
 * `Authorization: Bearer …`: the owner key (only its SHA-256 hash is configured), or a session
 * token of a user on the owner plan (`ACCOUNT_UNLIMITED_USERS`). Either way the link records only
 * "owner", never the user id. A request without Authorization is anonymous.
 * Nothing here logs request bodies, tokens or keys.
 */

import type { DailyLimits, LinkPreview, Store } from './store';
import { previewPage } from './preview-page';
import { bearerToken, verifySessionToken, type AuthConfig, type AuthResult, type KeySource } from './auth';
import { handleAccount, type AccountConfig } from './account-api';
import { planFor, shortLinkExpiries } from './plans';
import type { AccountStore } from './account-store';
import { handleLive } from './live-share-api';
import type { LiveAuthority, LiveShareStore } from './live-share-store';

export const BLOB_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Version byte, IV, at least one ciphertext byte and the GCM tag. */
export const MIN_BLOB_BYTES = 1 + IV_BYTES + 1 + TAG_BYTES;
const DAY_MS = 86_400_000;
const ID_LENGTH = 10;
const ID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const ID_PATTERN = /^[0-9A-Za-z]{10}$/;

export interface Config {
  /** The only origin allowed to call the API from a browser, e.g. https://typebridge.net. */
  allowedOrigin: string;
  /** Expiry choices, in days, that anyone may pick. */
  freeExpiryDays: number[];
  /** Used when a request names no expiry; must be one of freeExpiryDays. */
  defaultExpiryDays: number;
  maxBlobBytes: number;
  /** What may be made without an account in one UTC day, all addresses together. */
  anonymousPerDay: DailyLimits;
  /** Lowercase hex SHA-256 of the owner key, or empty when no owner key is configured. */
  ownerKeyHash: string;
}

export interface Limiter {
  /** Resolves true when the request may proceed. */
  allow(kind: 'upload' | 'read' | 'account' | 'live-head', key: string): Promise<boolean>;
}

export interface Deps {
  store: Store;
  config: Config;
  now: () => number;
  randomBytes: (length: number) => Uint8Array;
  limiter?: Limiter;
  /** Optional sign-in (#435); without it the account routes answer 404. */
  auth?: { config: AuthConfig; keys: KeySource };
  /** Account storage (#435); needs `auth`. */
  account?: { store: AccountStore; config: AccountConfig };
  /** Experimental #692. Not constructed unless explicitly enabled. */
  liveShare?: LiveShareStore;
}

const encoder = new TextEncoder();

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Compares two strings in time that depends only on their lengths. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A random base62 id; rejection sampling keeps every character equally likely. */
export function makeId(randomBytes: (length: number) => Uint8Array): string {
  let id = '';
  while (id.length < ID_LENGTH) {
    for (const byte of randomBytes(16)) {
      if (byte < 248 && id.length < ID_LENGTH) id += ID_ALPHABET[byte % 62];
    }
  }
  return id;
}

export function parseConfig(env: Record<string, unknown>): Config {
  const text = (name: string, fallback: string) => (typeof env[name] === 'string' && env[name] !== '' ? (env[name] as string) : fallback);
  const freeExpiryDays = text('FREE_EXPIRY_DAYS', '1,3,7')
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((days) => Number.isInteger(days) && days > 0);
  const defaultExpiryDays = Number(text('DEFAULT_EXPIRY_DAYS', '3'));
  if (freeExpiryDays.length === 0 || !freeExpiryDays.includes(defaultExpiryDays)) {
    throw new Error('DEFAULT_EXPIRY_DAYS must be one of FREE_EXPIRY_DAYS');
  }
  const maxBlobBytes = Number(text('MAX_BLOB_BYTES', '36029'));
  if (!Number.isInteger(maxBlobBytes) || maxBlobBytes < MIN_BLOB_BYTES) throw new Error('MAX_BLOB_BYTES is invalid');
  const wholeNumber = (name: string, fallback: string) => {
    // Without quotes in wrangler.toml it is a number or false, which `text` would take for a missing setting.
    const value = env[name] === undefined ? fallback : String(env[name]) || fallback;
    if (!/^\d+$/.test(value)) throw new Error(`${name} must be a whole number`);
    return Number(value);
  };
  const ownerKeyHash = text('OWNER_KEY_SHA256', '').trim().toLowerCase();
  if (ownerKeyHash !== '' && !/^[0-9a-f]{64}$/.test(ownerKeyHash)) throw new Error('OWNER_KEY_SHA256 must be 64 hex characters');
  return {
    allowedOrigin: text('ALLOWED_ORIGIN', 'https://typebridge.net'),
    freeExpiryDays,
    defaultExpiryDays,
    maxBlobBytes,
    anonymousPerDay: { links: wholeNumber('ANONYMOUS_LINKS_PER_DAY', '1000'), bytes: wholeNumber('ANONYMOUS_BYTES_PER_DAY', '209715200') },
    ownerKeyHash,
  };
}

function corsHeaders(config: Config, request: Request): Headers {
  const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' });
  if (request.headers.get('Origin') === config.allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', config.allowedOrigin);
    // Exposure is decided by the actual response, not the preflight.
    headers.set('Access-Control-Expose-Headers', 'X-Expires-At');
  }
  return headers;
}

function json(config: Config, request: Request, status: number, body: unknown): Response {
  const headers = corsHeaders(config, request);
  headers.set('Content-Type', 'application/json');
  return new Response(JSON.stringify(body), { status, headers });
}

const fail = (config: Config, request: Request, status: number, error: string) => json(config, request, status, { error });

async function isOwnerKey(config: Config, request: Request): Promise<boolean> {
  if (config.ownerKeyHash === '') return false;
  const match = /^Bearer (\S+)$/.exec(request.headers.get('Authorization') ?? '');
  if (!match) return false;
  return sameText(await sha256Hex(match[1]), config.ownerKeyHash);
}

/**
 * Who may choose expiries beyond the free ones: 'owner' (the owner key, or a session of a user on
 * the owner plan), 'anyone' (no Authorization, or a signed-in user on the free plan), or a
 * Response refusing a key or token that does not check out.
 */
async function linkAuthority(deps: Deps, request: Request): Promise<'owner' | 'member' | 'anyone' | Response> {
  const { config } = deps;
  if (!request.headers.has('Authorization')) return 'anyone';
  if (await isOwnerKey(config, request)) return 'owner';
  // A session token is a JWT; anything else was meant as the owner key.
  if (bearerToken(request) === undefined || !deps.auth?.config.issuer) return fail(config, request, 401, 'bad_owner_key');
  const user = await signedIn(deps, request);
  if (user instanceof Response) return user;
  return planFor(user.userId, deps.account?.config) === 'owner' ? 'owner' : 'member';
}

/** The preview image (#514): a PNG card the author's browser drew, exactly 1200×630. */
export const PREVIEW_IMAGE_MAX_BYTES = 400_000;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** True for a PNG whose header chunk says 1200×630 (the size Open Graph cards use). */
export function isPreviewPng(bytes: Uint8Array): boolean {
  if (bytes.length < 33 || !PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdr = String.fromCharCode(...bytes.subarray(12, 16));
  return view.getUint32(8) === 13 && ihdr === 'IHDR' && view.getUint32(16) === 1200 && view.getUint32(20) === 630;
}

/** Longest public preview title and description, in characters (#514). */
export const PREVIEW_TITLE_MAX = 120;
export const PREVIEW_DESCRIPTION_MAX = 200;

/** Plain text on one line: control and format characters dropped, whitespace collapsed. */
function previewText(raw: string | null): string {
  return (raw ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

/** The opt-in preview from the query (#514), none when no title is given, or an error code. */
function parsePreview(url: URL): { preview: LinkPreview | null } | { error: string } {
  const title = previewText(url.searchParams.get('previewTitle'));
  const description = previewText(url.searchParams.get('previewDescription'));
  if (title === '') return description === '' ? { preview: null } : { error: 'bad_preview' };
  if ([...title].length > PREVIEW_TITLE_MAX || [...description].length > PREVIEW_DESCRIPTION_MAX) return { error: 'bad_preview' };
  return { preview: { title, description } };
}

/** Resolves the requested expiry to a timestamp (null = never), or an error code. */
function resolveExpiry(deps: Deps, raw: string | null, owner: boolean): { expiresAt: number | null } | { error: string } {
  if (raw === null || raw === '') return { expiresAt: deps.now() + deps.config.defaultExpiryDays * DAY_MS };
  if (raw === 'never') return owner ? { expiresAt: null } : { error: 'expiry_not_allowed' };
  if (!/^[1-9][0-9]{0,4}$/.test(raw)) return { error: 'bad_expiry' };
  const days = Number(raw);
  if (!owner && !deps.config.freeExpiryDays.includes(days)) return { error: 'expiry_not_allowed' };
  return { expiresAt: deps.now() + days * DAY_MS };
}

/** Reads the body, stopping as soon as it exceeds `max` bytes (a chunked upload has no Content-Length). */
async function readLimited(request: Request, max: number): Promise<Uint8Array | 'too-large'> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return 'too-large';
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * What the per-address rate limits count: an IPv4 address, or the first 64 bits of an IPv6 one,
 * because one connection normally has all the addresses below its /64.
 */
export function clientKey(request: Request): string {
  const address = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  // An IPv4 address, also one written inside IPv6 (::ffff:192.0.2.1).
  if (!address.includes(':') || address.includes('.')) return address;
  const [before, after] = address.toLowerCase().split('::').map((part) => (part === '' ? [] : part.split(':')));
  const zeros = after ? Math.max(0, 8 - before.length - after.length) : 0;
  const groups = [...before, ...Array<string>(zeros).fill('0'), ...(after ?? [])];
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

async function create(deps: Deps, request: Request, url: URL): Promise<Response> {
  const { config } = deps;
  const authority = await linkAuthority(deps, request);
  if (authority instanceof Response) return authority;
  const owner = authority === 'owner';
  const expiry = resolveExpiry(deps, url.searchParams.get('expires'), owner);
  if ('error' in expiry) return fail(config, request, 400, expiry.error);
  // Public preview text is only for signed-in users and the owner: anonymous links cannot publish it.
  const preview = parsePreview(url);
  if ('error' in preview) return fail(config, request, 400, preview.error);
  if (preview.preview && authority === 'anyone') return fail(config, request, 403, 'preview_not_allowed');
  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (declared > config.maxBlobBytes) return fail(config, request, 413, 'too_large');
  if (!owner && deps.limiter && !(await deps.limiter.allow('upload', clientKey(request)))) {
    return fail(config, request, 429, 'rate_limited');
  }
  const bytes = await readLimited(request, config.maxBlobBytes);
  if (bytes === 'too-large') return fail(config, request, 413, 'too_large');
  if (bytes.length < MIN_BLOB_BYTES || bytes[0] !== BLOB_VERSION) return fail(config, request, 400, 'bad_blob');
  // Last, so that a refused upload never counts. One that fails in storage after this stays counted.
  if (authority === 'anyone' && !(await deps.store.countAnonymousLink(bytes.length, deps.now(), config.anonymousPerDay))) {
    return fail(config, request, 503, 'daily_limit');
  }

  const deleteToken = base64url(deps.randomBytes(24));
  const deleteTokenHash = await sha256Hex(deleteToken);
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = makeId(deps.randomBytes);
    const inserted = await deps.store.insert(
      { id, ownerId: owner ? 'owner' : null, createdAt: deps.now(), expiresAt: expiry.expiresAt, size: bytes.length, deleteTokenHash, preview: preview.preview },
      bytes,
    );
    if (inserted) return json(config, request, 201, { id, deleteToken, expiresAt: expiry.expiresAt });
  }
  return fail(config, request, 503, 'id_collision');
}

/** Verifies the session token; a Response when the request may not continue. */
async function signedIn(deps: Deps, request: Request): Promise<{ userId: string } | Response> {
  const { config } = deps;
  if (!deps.auth?.config.issuer) return fail(config, request, 404, 'not_found');
  let result: AuthResult;
  try {
    result = await verifySessionToken(bearerToken(request), deps.auth.config, deps.auth.keys, deps.now());
  } catch {
    return fail(config, request, 503, 'auth_unavailable');
  }
  if (result.ok) return { userId: result.userId };
  if (result.reason === 'not-invited') return fail(config, request, 403, 'not_invited');
  return fail(config, request, 401, result.reason === 'expired' ? 'token_expired' : 'not_signed_in');
}

/** Who is signed in (#435): the first account route, and a check that sign-in works end to end. */
async function me(deps: Deps, request: Request): Promise<Response> {
  const user = await signedIn(deps, request);
  if (user instanceof Response) return user;
  const plan = planFor(user.userId, deps.account?.config);
  return json(deps.config, request, 200, { userId: user.userId, plan, shortLinkExpiries: shortLinkExpiries(plan, deps.config.freeExpiryDays) });
}

async function account(deps: Deps, request: Request, url: URL, path: string[]): Promise<Response> {
  const { config } = deps;
  if (!deps.account) return fail(config, request, 404, 'not_found');
  const user = await signedIn(deps, request);
  if (user instanceof Response) return user;
  // Per user, not per address: people may share one, and one person may use several.
  if (deps.limiter && planFor(user.userId, deps.account.config) !== 'owner' && !(await deps.limiter.allow('account', user.userId))) return fail(config, request, 429, 'rate_limited');
  return handleAccount(
    {
      store: deps.account.store,
      liveShare: deps.liveShare,
      config: deps.account.config,
      userId: user.userId,
      now: deps.now,
      readBody: (max) => readLimited(request, max),
      reply: (status, body) => (body === undefined ? new Response(null, { status, headers: corsHeaders(config, request) }) : json(config, request, status, body)),
    },
    request.method,
    path,
    url,
  );
}

/** Account owners authenticate with their normal session; anonymous participants present
 * the document capability in Authorization, never in a URL or cookie. */
async function liveShare(deps: Deps, request: Request, url: URL, path: string[]): Promise<Response> {
  const { config, account: accounts, liveShare: store } = deps;
  if (!store || !accounts || !deps.auth?.config.issuer) return fail(config, request, 404, 'not_found');
  let authority: LiveAuthority;
  const header = request.headers.get('Authorization') ?? '';
  // Canonical unpadded base64url for 32 bytes; trailing padding bits must be zero.
  const token = /^Live ([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/.exec(header)?.[1];
  // Isolate disabled live traffic from ordinary short-link/account limits.
  // Metadata polling and expensive ciphertext fetches have distinct bounded
  // lanes. Revocation is not charged to the automatically active poll/write lanes.
  const headRead = request.method === 'GET' && path.length === 1;
  const contentRead = request.method === 'GET' && path.length === 2 && path[1] === 'content';
  const limited = () => {
    const response = fail(config, request, 429, 'rate_limited');
    response.headers.set('Retry-After', '60');
    return response;
  };
  if (token) {
    const kind = headRead ? 'live-head' : request.method === 'GET' ? 'read' : 'upload';
    const lane = headRead ? 'head' : contentRead ? 'content' : 'other';
    if (deps.limiter && !(await deps.limiter.allow(kind, 'live-guest-ip:' + lane + ':' + clientKey(request)))) return limited();
    // Bound preauth D1 work before checking the incarnation. A blocked request
    // performs no database, JWKS, grant hashing, or ciphertext work.
    if (!(await store.ready())) return fail(config, request, 503, 'live_unavailable');
    authority = { tokenHash: await sha256Hex(token), admittedOwners: () => deps.auth?.config.allowedUsers ?? [] };
    // Never send the raw capability into the limiter. The active token
    // hash is unique per share grant; this scopes the budget across IPs.
    // Do not charge invalid arbitrary tokens to a known share id: that
    // would let an unauthorized caller exhaust a legitimate grant's lane.
    if (deps.limiter && !(await deps.limiter.allow(kind, 'live-guest-grant:' + lane + ':' + authority.tokenHash))) return limited();
  } else {
    const publish = request.method === 'PUT' && path.length === 1;
    const revoke = request.method === 'POST' && path.length === 2 && path[1] === 'revoke';
    const pollingHead = headRead && url.search === '?poll=1';
    const kind = pollingHead || contentRead ? 'read' : publish ? 'upload' : 'account';
    const lane = pollingHead ? 'head': headRead ? 'inspect' : contentRead ? 'content' : publish ? 'publish' : revoke ? 'revoke' : 'control';
    if (deps.limiter && !(await deps.limiter.allow(kind, 'live-owner-ingress:' + lane + ':' + clientKey(request)))) return limited();
    if (!(await store.ready())) return fail(config, request, 503, 'live_unavailable');
    if (header.startsWith('Live ')) return fail(config, request, 404, 'not_found');
    const user = await signedIn(deps, request);
    if (user instanceof Response) return user;
    if (deps.limiter && !(await deps.limiter.allow(kind, 'live-owner:' + lane + ':' + user.userId))) return limited();
    authority = { owner: user.userId };
  }
  try {
    return await handleLive({
      store, authority, now: deps.now, readBody: (max) => readLimited(request, max),
      reply: (status, body) => json(config, request, status, body),
      originalFence: async (id, revision, fingerprint) => 'owner' in authority ? accounts.store.resolveFence(authority.owner, id, revision, fingerprint) : null,
      ownerKeyId: async () => 'owner' in authority ? (await accounts.store.keys(authority.owner))[0]?.key_id ?? null : null,
    }, request.method, path, url);
  } catch {
    // Never log a request, an envelope, a token or an exception supplied by its caller.
    return fail(config, request, 503, 'try_again');
  }
}

async function read(deps: Deps, request: Request, id: string): Promise<Response> {
  const { config } = deps;
  const owner = await isOwnerKey(config, request);
  if (!owner && deps.limiter && !(await deps.limiter.allow('read', clientKey(request)))) return fail(config, request, 429, 'rate_limited');
  const found = await deps.store.get(id);
  if (!found) return fail(config, request, 404, 'not_found');
  if (found.meta.expiresAt !== null && found.meta.expiresAt <= deps.now()) return fail(config, request, 410, 'expired');
  const headers = corsHeaders(config, request);
  headers.set('Content-Type', 'application/octet-stream');
  if (found.meta.expiresAt !== null) headers.set('X-Expires-At', String(found.meta.expiresAt));
  return new Response(found.bytes.slice(), { status: 200, headers });
}

/** Whether the request may delete the link or its preview: with its delete token or the owner key. */
async function mayDelete(deps: Deps, request: Request, id: string): Promise<boolean> {
  const meta = await deps.store.getMeta(id);
  const token = request.headers.get('X-Delete-Token') ?? '';
  return meta !== null && ((token !== '' && sameText(await sha256Hex(token), meta.deleteTokenHash)) || (await isOwnerKey(deps.config, request)));
}

async function remove(deps: Deps, request: Request, id: string): Promise<Response> {
  const { config } = deps;
  // An unknown id and a wrong token look the same, so ids cannot be probed with DELETE.
  if (!(await mayDelete(deps, request, id))) return fail(config, request, 403, 'forbidden');
  await deps.store.delete(id);
  return new Response(null, { status: 204, headers: corsHeaders(config, request) });
}

/**
 * Removes a link's public preview and keeps the link (#514): /p/<id> then shows the generic card
 * and still opens the document. A link without a preview gets 204 too, so a retry is safe.
 */
async function removePreview(deps: Deps, request: Request, id: string): Promise<Response> {
  const { config } = deps;
  // The link may also be deleted between the check and the removal; then it is unknown as well.
  if (!(await mayDelete(deps, request, id)) || !(await deps.store.removePreview(id, deps.now()))) return fail(config, request, 403, 'forbidden');
  return new Response(null, { status: 204, headers: corsHeaders(config, request) });
}

/**
 * Stores the preview image of a link that has a preview (#514). Only its creator may, shown by
 * the delete token; the image is public like the preview text, and goes when the link goes.
 */
async function putPreviewImage(deps: Deps, request: Request, id: string): Promise<Response> {
  const { config } = deps;
  const meta = await deps.store.getMeta(id);
  const token = request.headers.get('X-Delete-Token') ?? '';
  const allowed = meta !== null && token !== '' && sameText(await sha256Hex(token), meta.deleteTokenHash);
  if (!meta || !allowed) return fail(config, request, 403, 'forbidden');
  if (!meta.preview) return fail(config, request, 409, 'no_preview');
  if (deps.limiter && !(await deps.limiter.allow('upload', clientKey(request)))) return fail(config, request, 429, 'rate_limited');
  if (Number(request.headers.get('Content-Length') ?? '0') > PREVIEW_IMAGE_MAX_BYTES) return fail(config, request, 413, 'too_large');
  const bytes = await readLimited(request, PREVIEW_IMAGE_MAX_BYTES);
  if (bytes === 'too-large') return fail(config, request, 413, 'too_large');
  if (!isPreviewPng(bytes)) return fail(config, request, 400, 'bad_image');
  // The link or its preview may have been removed while the image was on the way: then it gets the
  // same answer as any unknown id.
  if (!(await deps.store.putPreviewImage(id, bytes, deps.now()))) return fail(config, request, 403, 'forbidden');
  return new Response(null, { status: 204, headers: corsHeaders(config, request) });
}

async function update(deps: Deps, request: Request, url: URL, id: string): Promise<Response> {
  const { config } = deps;
  const authority = await linkAuthority(deps, request);
  if (authority instanceof Response) return authority;
  if (authority !== 'owner') return fail(config, request, 403, 'forbidden');
  const meta = await deps.store.getMeta(id);
  if (!meta) return fail(config, request, 404, 'not_found');
  const expiry = resolveExpiry(deps, url.searchParams.get('expires'), true);
  if ('error' in expiry) return fail(config, request, 400, expiry.error);
  // Cleanup may delete the blob between the lookup and this update; then it is gone.
  if (!(await deps.store.setExpiry(id, expiry.expiresAt))) return fail(config, request, 404, 'not_found');
  return json(config, request, 200, { expiresAt: expiry.expiresAt });
}

/**
 * The link-preview page for /p/<id> (#514): crawlers read its Open Graph tags; browsers go on to
 * /s/#<id>.<key> with the key from their own fragment, which never reaches this server. Unknown,
 * expired or preview-less ids get the generic card, and /s/ explains the link.
 */
/** A live link's metadata (not expired, not being deleted), or null. */
async function liveMeta(deps: Deps, id: string) {
  const meta = ID_PATTERN.test(id) ? await deps.store.getMeta(id) : null;
  return meta && (meta.expiresAt === null || meta.expiresAt > deps.now()) ? meta : null;
}

const tooMany = () => new Response('Too many requests', { status: 429, headers: { 'Retry-After': '60' } });

/** The preview image for crawlers, or the generic card's image when there is none (#514). */
async function previewImage(deps: Deps, request: Request, id: string): Promise<Response> {
  if (deps.limiter && !(await deps.limiter.allow('read', clientKey(request)))) return tooMany();
  const live = await liveMeta(deps, id);
  const png = live?.preview ? await deps.store.getPreviewImage(id) : null;
  if (!png) return new Response(null, { status: 302, headers: { Location: `${deps.config.allowedOrigin}/og-image.png`, 'Cache-Control': 'public, max-age=300' } });
  return new Response(png.slice(), {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=300',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    },
  });
}

async function previewLink(deps: Deps, request: Request, id: string): Promise<Response> {
  const { config } = deps;
  if (deps.limiter && !(await deps.limiter.allow('read', clientKey(request)))) return tooMany();
  const live = await liveMeta(deps, id);
  // The image lives next to this page (the API host), so crawlers fetch it from where they found the card.
  const image = live?.preview ? `${new URL(request.url).origin}/p/${id}/og.png` : undefined;
  const page = await previewPage({ site: config.allowedOrigin, id: ID_PATTERN.test(id) ? id : '', preview: live?.preview ?? null, image });
  return new Response(page.html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': page.csp,
      // Short, so a deleted link's preview disappears quickly from here; social sites keep their own copies.
      'Cache-Control': 'public, max-age=300',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    },
  });
}

export async function handle(request: Request, deps: Deps): Promise<Response> {
  const { config } = deps;
  const url = new URL(request.url);
  const preview = /^\/p\/([^/]+)(\/og\.png)?$/.exec(url.pathname);
  if (preview && (request.method === 'GET' || request.method === 'HEAD')) return preview[2] ? previewImage(deps, request, preview[1]) : previewLink(deps, request, preview[1]);
  const origin = request.headers.get('Origin');
  // Browsers send Origin on cross-origin calls; refuse other sites outright.
  if (origin !== null && origin !== config.allowedOrigin) return fail(config, request, 403, 'origin_not_allowed');

  if (request.method === 'OPTIONS') {
    const headers = corsHeaders(config, request);
    headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Delete-Token');
    headers.set('Access-Control-Max-Age', '86400');
    return new Response(null, { status: 204, headers });
  }

  if (url.pathname.startsWith('/api/v1/live/')) {
    return liveShare(deps, request, url, url.pathname.slice('/api/v1/live/'.length).split('/'));
  }
  if (url.pathname.startsWith('/api/v1/account/')) {
    return account(deps, request, url, url.pathname.slice('/api/v1/account/'.length).split('/'));
  }
  if (url.pathname === '/api/v1/me') {
    return request.method === 'GET' ? me(deps, request) : fail(config, request, 405, 'method_not_allowed');
  }
  if (url.pathname === '/api/v1/s') {
    return request.method === 'POST' ? create(deps, request, url) : fail(config, request, 405, 'method_not_allowed');
  }
  const imageUpload = /^\/api\/v1\/s\/([^/]+)\/preview-image$/.exec(url.pathname);
  if (imageUpload) {
    if (!ID_PATTERN.test(imageUpload[1])) return fail(config, request, 404, 'not_found');
    return request.method === 'PUT' ? putPreviewImage(deps, request, imageUpload[1]) : fail(config, request, 405, 'method_not_allowed');
  }
  const previewRemoval = /^\/api\/v1\/s\/([^/]+)\/preview$/.exec(url.pathname);
  if (previewRemoval) {
    if (!ID_PATTERN.test(previewRemoval[1])) return fail(config, request, 404, 'not_found');
    return request.method === 'DELETE' ? removePreview(deps, request, previewRemoval[1]) : fail(config, request, 405, 'method_not_allowed');
  }
  const match = /^\/api\/v1\/s\/([^/]+)$/.exec(url.pathname);
  if (match) {
    const id = match[1];
    if (!ID_PATTERN.test(id)) return fail(config, request, 404, 'not_found');
    if (request.method === 'GET') return read(deps, request, id);
    if (request.method === 'DELETE') return remove(deps, request, id);
    if (request.method === 'PATCH') return update(deps, request, url, id);
    return fail(config, request, 405, 'method_not_allowed');
  }
  return fail(config, request, 404, 'not_found');
}
