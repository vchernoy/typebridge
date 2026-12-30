/**
 * Account routes (#435). Every route needs a valid, invited session token. Bodies carry only
 * what the browser already encrypted: wrapped keys, sealed titles and sealed content.
 *
 *   GET    /api/v1/account/keys                    → 200 {keys: [{method, wrapped}]}
 *   PUT    /api/v1/account/keys/<method>   {wrapped} → 204
 *   DELETE /api/v1/account/keys/<method>?version=<v>&key=<keyId> → 204; 409 last_key, wrong_key
 *   GET    /api/v1/account/docs                    → 200 {docs, usedBytes, quotaBytes}
 *   GET    /api/v1/account/docs/<id>               → 200 {id, revision, updatedAt, fingerprint, wrappedKey, sealedTitle, content}
 *   PUT    /api/v1/account/docs/<id>?base=<rev>&key=<keyId>[&keepDeleted=1][&fence=<fingerprint>|new]  {wrappedKey, sealedTitle, content}
 *                                                  → 200 {revision}; 409 {error: conflict, revision};
 *                                                    413 quota_exceeded; 403 document_limit (not when saving a live document)
 *   DELETE /api/v1/account/docs/<id>?revision=<rev>&key=<keyId> → 204; 409 {error: conflict, revision}
 *   POST   /api/v1/account/rotate  {fromKeyId, toKeyId, recovery, docs: [{id, revision, wrappedKey}]}
 *                                                  → 200 {version}; 409 {error: conflict, keyId}; 409 live_share_present
 *
 * Rotating replaces the master key (#447), so an old recovery code, passkey or passphrase, and
 * any copy of their wrappers, no longer opens the documents' keys: the browser wraps every live
 * document's key again with a new master key and sends them with the new recovery code's wrapper.
 * It is one transaction, and only if `fromKeyId` is the account's key and `docs` lists every live
 * document at its current revision (else a conflict: list again). The other unlock methods wrap
 * the old key, so they are removed. A repeat after success (a lost answer) succeeds again.
 *
 * A write at the revision a document was deleted at creates it again, unless it says
 * `keepDeleted=1`: then it is a conflict like any other write to a deleted document.
 *
 * `fingerprint` (in GET) names one exact stored revision. A write with `fence=<fingerprint>`
 * replaces only that stored revision, so a save from a revision whose history was discarded by a
 * database restore is a conflict even after the revision number caught up again (#662).
 * `fence=new` asks the same for a write that has no stored revision to name (a new document, or
 * one created again). With either, 200 and 409 also carry the `fingerprint` now stored.
 *
 * Any route answers 429 {error: rate_limited} to a user who sends too many requests (api.ts).
 *
 * Document writes name the master key they were made with (`key`). It must be the account's:
 * otherwise 409 {error: wrong_key, keyId}. A browser that changed accounts while a write was
 * pending then cannot store, or delete, another account's documents with the wrong key.
 */
import { matches, type LiveShareStore } from './live-share-store';
import { TOTAL_DOCUMENTS_FACTOR, UNLOCK_METHODS, type AccountStore, type Rotation, type UnlockMethod } from './account-store';

export interface AccountConfig {
  /** Total sealed bytes a user may store, unless listed in unlimitedUsers. */
  quotaBytes: number;
  /** Largest request body for one document. */
  maxDocBytes: number;
  /** Live documents a user may have, unless listed in unlimitedUsers; see AccountLimits for deleted ones. */
  maxDocuments: number;
  /** User ids without a storage quota, document limit or rate limit (the owner). */
  unlimitedUsers: string[];
}

export function parseAccountConfig(env: Record<string, unknown>): AccountConfig {
  const number = (name: string, fallback: number) => {
    const raw = env[name];
    const value = typeof raw === 'string' && /^[1-9][0-9]*$/.test(raw.trim()) ? Number(raw.trim()) : fallback;
    return value;
  };
  const list = typeof env.ACCOUNT_UNLIMITED_USERS === 'string' ? env.ACCOUNT_UNLIMITED_USERS.split(',').map((item) => item.trim()).filter(Boolean) : [];
  return { quotaBytes: number('ACCOUNT_QUOTA_BYTES', 10 * 1024 * 1024), maxDocBytes: number('ACCOUNT_MAX_DOC_BYTES', 4 * 1024 * 1024), maxDocuments: number('ACCOUNT_DOCUMENT_LIMIT', 2000), unlimitedUsers: list };
}

export interface AccountContext {
  store: AccountStore;
  liveShare?: LiveShareStore;
  config: AccountConfig;
  userId: string;
  /** Read when storage work starts, after the body has arrived. */
  now: () => number;
  /** Reads the request body, or 'too-large' past `max` bytes. */
  readBody: (max: number) => Promise<Uint8Array | 'too-large'>;
  reply: (status: number, body?: unknown) => Response;
}

const DOC_ID = /^[A-Za-z0-9_-]{1,64}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const WRAPPED_MAX = 4096;

/** Optional fields of a wrapped master key (WrappedMasterKey in src/account/keys.ts), besides its method. */
const WRAPPED_KEY_FIELDS = ['salt', 'iterations', 'credential', 'prfSalt'] as const;

/**
 * A browser-made envelope: `{v: 1, iv, ct}` with base64url fields, for an unlock method also its
 * name and WRAPPED_KEY_FIELDS. Returned as compact JSON of those fields only, so nothing else a
 * request carries is stored. A known field of the wrong type is refused.
 */
function envelope(value: unknown, maxChars: number, unlock?: UnlockMethod): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.v !== 1 || typeof record.iv !== 'string' || typeof record.ct !== 'string' || !B64URL.test(record.iv) || !B64URL.test(record.ct)) return undefined;
  const kept: Record<string, unknown> = { v: 1, ...(unlock ? { method: unlock } : {}), iv: record.iv, ct: record.ct };
  for (const field of unlock ? WRAPPED_KEY_FIELDS : []) {
    const item = record[field];
    if (item === undefined) continue;
    if (field === 'iterations' ? !Number.isSafeInteger(item) : typeof item !== 'string' || !B64URL.test(item)) return undefined;
    kept[field] = item;
  }
  const text = JSON.stringify(kept);
  return text.length <= maxChars ? text : undefined;
}

/** A valid rotation request, with every envelope stored as compact JSON of its known fields. */
function rotationBody(body: Record<string, unknown>): Rotation | undefined {
  const { fromKeyId, toKeyId, docs } = body;
  if (typeof fromKeyId !== 'string' || typeof toKeyId !== 'string' || !KEY_ID.test(fromKeyId) || !KEY_ID.test(toKeyId) || fromKeyId === toKeyId) return undefined;
  const recoveryValue = body.recovery as { method?: unknown } | undefined;
  const recovery = recoveryValue && typeof recoveryValue === 'object' && recoveryValue.method === 'recovery-code' ? envelope(recoveryValue, WRAPPED_MAX, 'recovery-code') : undefined;
  if (!recovery || !Array.isArray(docs)) return undefined;
  const seen = new Set<string>();
  const out: Rotation['docs'] = [];
  for (const doc of docs as unknown[]) {
    if (!doc || typeof doc !== 'object') return undefined;
    const { id, revision, wrappedKey } = doc as Record<string, unknown>;
    // Each document once: a repeat could stand in for one left out.
    if (typeof id !== 'string' || !DOC_ID.test(id) || seen.has(id) || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) return undefined;
    const wrapped = envelope(wrappedKey, WRAPPED_MAX);
    if (!wrapped) return undefined;
    seen.add(id);
    out.push({ id, revision, wrappedKey: wrapped });
  }
  return { fromKeyId, toKeyId, recovery, docs: out };
}

async function readJson(ctx: AccountContext, max: number): Promise<Record<string, unknown> | 'too-large' | undefined> {
  const bytes = await ctx.readBody(max);
  if (bytes === 'too-large') return 'too-large';
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The browser's random id for the user's master key. */
const KEY_ID = /^[A-Za-z0-9_-]{16,64}$/;

const FINGERPRINT = /^[a-f0-9]{64}$/;

/** A rotation's list of documents is one bound parameter, which D1 limits to 2 MB. */
const ROTATION_MAX = 2_000_000;

const revisionParam = (raw: string | null) => (raw !== null && /^(0|[1-9][0-9]{0,8})$/.test(raw) ? Number(raw) : undefined);

export async function handleAccount(ctx: AccountContext, method: string, path: string[], url: URL): Promise<Response> {
  const { store, userId } = ctx;
  const [section, item, extra] = path;
  if (extra !== undefined) return ctx.reply(404, { error: 'not_found' });

  if (section === 'keys') {
    if (item === undefined) {
      if (method !== 'GET') return ctx.reply(405, { error: 'method_not_allowed' });
      const keys = await store.keys(userId);
      return ctx.reply(200, { keys: keys.map((key) => ({ method: key.method, keyId: key.key_id, version: key.version, wrapped: JSON.parse(key.wrapped) as unknown })) });
    }
    if (!(UNLOCK_METHODS as readonly string[]).includes(item)) return ctx.reply(404, { error: 'not_found' });
    const unlock = item as UnlockMethod;
    if (method === 'PUT') {
      const base = revisionParam(url.searchParams.get('base'));
      if (base === undefined) return ctx.reply(400, { error: 'bad_revision' });
      const body = await readJson(ctx, WRAPPED_MAX + 256);
      if (body === 'too-large') return ctx.reply(413, { error: 'too_large' });
      const keyId = body && typeof body.keyId === 'string' && KEY_ID.test(body.keyId) ? body.keyId : undefined;
      const wrapped = body && body.wrapped && typeof body.wrapped === 'object' && (body.wrapped as { method?: unknown }).method === unlock ? envelope(body.wrapped, WRAPPED_MAX, unlock) : undefined;
      if (!wrapped || !keyId) return ctx.reply(400, { error: 'bad_key' });
      const result = await store.putKey(userId, unlock, keyId, wrapped, base, ctx.now());
      return result.ok ? ctx.reply(200, { version: result.version }) : ctx.reply(409, { error: 'conflict', version: result.version, keyId: result.keyId });
    }
    if (method === 'DELETE') {
      const version = revisionParam(url.searchParams.get('version'));
      if (version === undefined || version === 0) return ctx.reply(400, { error: 'bad_revision' });
      // Like document writes, the delete names the account's key id, so a page that switched
      // accounts cannot remove the new account's unlock method by its method and version.
      const accountKey = (await store.keys(userId))[0]?.key_id ?? null;
      if (accountKey !== null && url.searchParams.get('key') !== accountKey) return ctx.reply(409, { error: 'wrong_key', keyId: accountKey });
      const result = await store.deleteKey(userId, unlock, version);
      if (result.ok) return ctx.reply(204);
      if ('last' in result) return ctx.reply(409, { error: 'last_key' });
      return result.version === null ? ctx.reply(404, { error: 'not_found' }) : ctx.reply(409, { error: 'conflict', version: result.version, keyId: result.keyId });
    }
    return ctx.reply(405, { error: 'method_not_allowed' });
  }

  if (section === 'rotate') {
    if (item !== undefined) return ctx.reply(404, { error: 'not_found' });
    if (method !== 'POST') return ctx.reply(405, { error: 'method_not_allowed' });
    const body = await readJson(ctx, ROTATION_MAX);
    if (body === 'too-large') return ctx.reply(413, { error: 'too_large' });
    const rotation = body && rotationBody(body);
    if (!rotation) return ctx.reply(400, { error: 'bad_rotation' });
    const result = await store.rotate(userId, rotation, ctx.now());
    if (result.ok) return ctx.reply(200, { version: result.version });
    return result.reason === 'live_share' ? ctx.reply(409, { error: 'live_share_present' }) : ctx.reply(409, { error: 'conflict', keyId: result.keyId });
  }

  if (section === 'docs') {
    const unlimited = ctx.config.unlimitedUsers.includes(userId);
    if (item === undefined) {
      if (method !== 'GET') return ctx.reply(405, { error: 'method_not_allowed' });
      const docs = await store.list(userId);
      const usedBytes = docs.reduce((sum, doc) => sum + doc.size, 0);
      return ctx.reply(200, {
        docs: docs.map((doc) => ({ ...doc, wrappedKey: JSON.parse(doc.wrappedKey) as unknown, sealedTitle: JSON.parse(doc.sealedTitle) as unknown })),
        usedBytes,
        quotaBytes: unlimited ? null : ctx.config.quotaBytes,
        ...(ctx.liveShare && await ctx.liveShare.ready() ? { liveShareAvailable: true } : {}),
      });
    }
    if (!DOC_ID.test(item)) return ctx.reply(404, { error: 'not_found' });
    if (method === 'GET') {
      const found = await store.get(userId, item);
      if (!found) return ctx.reply(404, { error: 'not_found' });
      const { doc, content, fingerprint } = found;
      return ctx.reply(200, {
        id: doc.id,
        revision: doc.revision,
        updatedAt: doc.updatedAt,
        fingerprint,
        wrappedKey: JSON.parse(doc.wrappedKey) as unknown,
        sealedTitle: JSON.parse(doc.sealedTitle) as unknown,
        content: JSON.parse(new TextDecoder().decode(content)) as unknown,
      });
    }
    // A quick answer for a page of another account; the write itself checks the key again in the
    // same statement, since a rotation (#447) can replace it meanwhile.
    if (method === 'PUT' || method === 'DELETE') {
      const accountKey = (await store.keys(userId))[0]?.key_id ?? null;
      if (accountKey === null || url.searchParams.get('key') !== accountKey) return ctx.reply(409, { error: 'wrong_key', keyId: accountKey });
    }
    if (method === 'PUT') {
      const base = revisionParam(url.searchParams.get('base'));
      if (base === undefined) return ctx.reply(400, { error: 'bad_revision' });
      const fenceParam = url.searchParams.get('fence');
      if (fenceParam !== null && !(fenceParam === 'new' || (FINGERPRINT.test(fenceParam) && base > 0))) return ctx.reply(400, { error: 'bad_fence' });
      const body = await readJson(ctx, ctx.config.maxDocBytes);
      if (body === 'too-large') return ctx.reply(413, { error: 'too_large' });
      const wrappedKey = body && envelope(body.wrappedKey, WRAPPED_MAX);
      const sealedTitle = body && envelope(body.sealedTitle, WRAPPED_MAX);
      const content = body && envelope(body.content, ctx.config.maxDocBytes);
      if (!wrappedKey || !sealedTitle || !content) return ctx.reply(400, { error: 'bad_document' });
      const bytes = new TextEncoder().encode(content);
      const limits = unlimited ? { quotaBytes: null, maxDocuments: null } : { quotaBytes: ctx.config.quotaBytes, maxDocuments: ctx.config.maxDocuments };
      let liveGuard;
      if (body && Object.hasOwn(body, 'liveSaveBack')) {
        if (!ctx.liveShare) return ctx.reply(404, { error: 'not_found' });
        if (!(await ctx.liveShare.ready())) return ctx.reply(503, { error: 'live_unavailable' });
        const g = body.liveSaveBack as Record<string, unknown> | null;
        const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v);
        if (!g || !hex(g.id) || !hex(g.generation) || !hex(g.commitId) || typeof g.revision !== 'number' || !Number.isInteger(g.revision) || g.revision < 1 || g.revision > 4096 ||
            typeof g.epoch !== 'number' || !Number.isInteger(g.epoch) || g.epoch < 1 || g.epoch > g.revision || typeof g.grantPresent !== 'boolean' ||
            typeof g.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(g.fingerprint) || base < 1 || url.searchParams.get('keepDeleted') !== '1') return ctx.reply(400, { error: 'bad_original' });
        const expected = { generation: g.generation, revision: g.revision, commitId: g.commitId, epoch: g.epoch };
        const source = await ctx.liveShare.head(g.id, { owner: userId }, ctx.now());
        if (!source || source.original_deleted !== 0 || !matches(source, expected) || source.original_id !== item || (source.token_hash !== null) !== g.grantPresent)
          return ctx.reply(409, { error: 'conflict' });
        const objectKey = await store.resolveFence(userId, item, base, g.fingerprint);
        if (!objectKey) return ctx.reply(409, { error: 'conflict' });
        liveGuard = { incarnation: ctx.liveShare.incarnation, id: g.id, generation: g.generation, revision: g.revision, commitId: g.commitId, epoch: g.epoch, grantPresent: g.grantPresent, objectKey, keyId: url.searchParams.get('key')! };
      }
      if (liveGuard && fenceParam !== null) return ctx.reply(400, { error: 'bad_fence' });
      let fence: string | undefined;
      if (fenceParam !== null && fenceParam !== 'new') {
        // A revision that is not stored any more (replaced, deleted or restored away) is a conflict.
        fence = (await store.resolveFence(userId, item, base, fenceParam)) ?? undefined;
        if (fence === undefined) {
          const state = await store.docState(userId, item);
          return ctx.reply(409, { error: 'conflict', revision: state.revision, ...(state.fingerprint ? { fingerprint: state.fingerprint } : {}), ...(state.deletedRevision ? { deletedRevision: state.deletedRevision } : {}) });
        }
      }
      const result = await store.put(userId, item, base, { wrappedKey, sealedTitle }, bytes, ctx.now(), limits, url.searchParams.get('keepDeleted') === '1', liveGuard, fence, url.searchParams.get('key')!);
      const told = fenceParam !== null && result.fingerprint ? { fingerprint: result.fingerprint } : {};
      // Nothing was saved: the upload outlived its claim (over an hour) and was cleaned up, or a
      // limit refused it and another request has made room since.
      if (!result.ok && result.tryAgain) return ctx.reply(503, { error: 'try_again' });
      if (!result.ok && result.wrongKey !== undefined) return ctx.reply(409, { error: 'wrong_key', keyId: result.wrongKey });
      if (!result.ok && result.documentLimit === 'live') return ctx.reply(403, { error: 'document_limit', documentLimit: ctx.config.maxDocuments });
      // Here deleting a document would not make room; `deletedIncluded` lets a client say so.
      if (!result.ok && result.documentLimit) return ctx.reply(403, { error: 'document_limit', documentLimit: ctx.config.maxDocuments * TOTAL_DOCUMENTS_FACTOR, deletedIncluded: true });
      if (!result.ok && result.quotaExceeded) return ctx.reply(413, { error: 'quota_exceeded', usedBytes: result.usedBytes, quotaBytes: ctx.config.quotaBytes });
      return result.ok ? ctx.reply(200, { revision: result.revision, ...told }) : ctx.reply(409, { error: 'conflict', revision: result.revision, ...told, ...(result.deletedRevision ? { deletedRevision: result.deletedRevision } : {}) });
    }
    if (method === 'DELETE') {
      const revision = revisionParam(url.searchParams.get('revision'));
      if (revision === undefined || revision === 0) return ctx.reply(400, { error: 'bad_revision' });
      const result = await store.delete(userId, item, revision, ctx.now(), url.searchParams.get('key')!);
      if (result.ok) return ctx.reply(204);
      if (result.wrongKey !== undefined) return ctx.reply(409, { error: 'wrong_key', keyId: result.wrongKey });
      return result.revision === null ? ctx.reply(404, { error: 'not_found' }) : ctx.reply(409, { error: 'conflict', revision: result.revision });
    }
    return ctx.reply(405, { error: 'method_not_allowed' });
  }
  return ctx.reply(404, { error: 'not_found' });
}
