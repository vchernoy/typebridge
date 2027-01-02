/** Live Share API (#692), available only in a separately opted-in local Worker. */
import {
  LIVE_MAX_DOC_BYTES, LIVE_MAX_DOCUMENTS, LIVE_MAX_EXPIRY_MS, LIVE_MAX_REVISION, matches,
  type LiveAuthority, type LiveBase, type LiveGrant, type LiveGrantScope, type LiveRevision, type LiveRow, type LiveVersionInfo, type LiveShareStore,
} from './live-share-store';

export interface LiveContext {
  store: LiveShareStore;
  authority: LiveAuthority;
  now: () => number;
  readBody: (max: number) => Promise<Uint8Array | 'too-large'>;
  reply: (status: number, body: unknown) => Response;
  /** Only owner requests consult their own existing account key id. */
  ownerKeyId: () => Promise<string | null>;
  originalFence: (id: string, revision: number, fingerprint: string) => Promise<string | null>;
}

const ID = /^[a-f0-9]{32}$/; // browser CSPRNG, 128 bits, independent of the link secret
const TOKEN_HASH = /^[a-f0-9]{64}$/;
const MAX_BODY = LIVE_MAX_DOC_BYTES + 4096;
const B64URL = /^[A-Za-z0-9_-]+$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const id = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
const int = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);

function canonicalBase64url(value: string): boolean {
  if (!B64URL.test(value) || value.length % 4 === 1) return false;
  // Unused trailing bits must be zero; don't allocate a second large decoded payload.
  const last = value[value.length - 1];
  if (value.length % 4 === 2) return 'AQgw'.includes(last);
  if (value.length % 4 === 3) return 'AEIMQUYcgkosw048'.includes(last);
  return true;
}

function envelope(value: unknown, wrapped: boolean): string | undefined {
  const body = object(value);
  if (!body || Object.keys(body).length !== 3 || body.v !== 1 || typeof body.iv !== 'string' || typeof body.ct !== 'string') return undefined;
  if (body.iv.length !== 16 || !canonicalBase64url(body.iv) || !canonicalBase64url(body.ct)) return undefined;
  // A wrapped 256-bit live key + GCM tag is exactly 48 bytes. A content ciphertext must
  // contain at least the GCM tag (16 bytes). The server never has the decryption key.
  if (wrapped ? body.ct.length !== 64 : body.ct.length < 22) return undefined;
  const compact = JSON.stringify({ v: 1, iv: body.iv, ct: body.ct });
  return compact.length <= LIVE_MAX_DOC_BYTES ? compact : undefined;
}

function base(body: Record<string, unknown>): LiveBase | undefined {
  if (!id(body.generation) || !id(body.commitId) || !int(body.revision) || body.revision < 1 || body.revision > LIVE_MAX_REVISION ||
      !int(body.epoch) || body.epoch < 1 || body.epoch > body.revision) return undefined;
  return { generation: body.generation, revision: body.revision, commitId: body.commitId, epoch: body.epoch };
}

const queryNumber = (raw: string | null) => raw !== null && /^[1-9][0-9]{0,3}$/.test(raw) ? Number(raw) : undefined;
function baseQuery(url: URL): LiveBase | undefined {
  return base({
    generation: url.searchParams.get('generation'), commitId: url.searchParams.get('commitId'),
    revision: queryNumber(url.searchParams.get('revision')), epoch: queryNumber(url.searchParams.get('epoch')),
  });
}

function revokeScope(body: Record<string, unknown>): LiveGrantScope | undefined {
  if (Object.keys(body).length !== 3 || !id(body.generation) || !int(body.epoch) || body.epoch < 1 || body.epoch > LIVE_MAX_REVISION ||
      typeof body.originalId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(body.originalId)) return undefined;
  return { generation: body.generation, epoch: body.epoch, originalId: body.originalId };
}

function revision(body: Record<string, unknown>): LiveRevision | undefined {
  const content = envelope(body.content, false);
  if (!content || !id(body.nextCommitId)) return undefined;
  return { commitId: body.nextCommitId, content: encoder.encode(content) };
}

function grant(body: Record<string, unknown>, now: number): LiveGrant | undefined {
  const wrappedKey = envelope(body.wrappedKey, true);
  if (!wrappedKey || typeof body.tokenHash !== 'string' || !TOKEN_HASH.test(body.tokenHash) ||
      (body.role !== 'view' && body.role !== 'edit') || !int(body.expiresAt) ||
      body.expiresAt <= now || body.expiresAt > now + LIVE_MAX_EXPIRY_MS) return undefined;
  return { tokenHash: body.tokenHash, role: body.role, expiresAt: body.expiresAt, wrappedKey };
}

function publicHead(row: LiveRow, owner: boolean, now: number) {
  return {
    id: row.id, generation: row.generation, revision: row.revision, commitId: row.commit_id, epoch: row.epoch,
    role: row.expires_at !== null && row.expires_at > now ? row.role : null,
    expiresAt: row.expires_at, updatedAt: row.updated_at, size: row.size,
    ...(owner ? { wrappedKey: JSON.parse(row.wrapped_key) as unknown, originalId: row.original_id, grantPresent: row.token_hash !== null, continuedFrom: row.continued_from, ...(row.original_deleted === 1 ? { originalDeleted: true } : {}) } : {}),
  };
}

function publicVersion(row: LiveVersionInfo) {
  return { id: row.doc_id, generation: row.generation, revision: row.revision, commitId: row.commit_id, epoch: row.epoch,
    sealedBytes: row.size, savedAt: row.saved_at, keptAt: row.kept_at };
}

async function readJson(ctx: LiveContext, max: number): Promise<Record<string, unknown> | 'too-large' | null> {
  const bytes = await ctx.readBody(max);
  if (bytes === 'too-large') return bytes;
  try {
    return object(JSON.parse(decoder.decode(bytes)));
  } catch {
    return null;
  }
}

export async function handleLive(ctx: LiveContext, method: string, path: string[], url: URL): Promise<Response> {
  const [doc, operation, extra] = path;
  const fail = (status: number, error: string) => ctx.reply(status, { error });
  const hidden = () => fail(404, 'not_found');
  const owner = 'owner' in ctx.authority ? ctx.authority.owner : null;
  // The owner list is not a document-id route. A share token (including a
  // valid Edit token) cannot discover even its own private original binding.
  if (doc === 'by-original') {
    if (owner === null || extra !== undefined || typeof operation !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(operation)) return hidden();
    if (method !== 'GET') return fail(405, 'method_not_allowed');
    const params = [...url.searchParams.keys()];
    const after = url.searchParams.get('after');
    if (params.length > 1 || (params.length === 1 && (params[0] !== 'after' || !id(after)))) return fail(400, 'bad_query');
    const at = ctx.now();
    const rows = await ctx.store.byOriginal(owner, operation, after ?? '');
    const copies = rows.slice(0, LIVE_MAX_DOCUMENTS).map(row => ({
      id: row.id, originalId: row.original_id, generation: row.generation, revision: row.revision,
      commitId: row.commit_id, epoch: row.epoch, role: row.expires_at !== null && row.expires_at > at ? row.role : null,
      expiresAt: row.expires_at, updatedAt: row.updated_at, grantPresent: row.grant_present === 1, continuedFrom: row.continued_from, continuedTo: row.continued_to, ...(row.original_deleted === 1 ? { originalDeleted: true } : {}),
    }));
    return ctx.reply(200, { originalId: operation, copies, next: rows.length > LIVE_MAX_DOCUMENTS ? copies.at(-1)!.id : null });
  }

  const head = (write = false) => ctx.store.head(doc, ctx.authority, ctx.now(), write);
  const replyHead = (status: number, row: LiveRow) => ctx.reply(status, publicHead(row, owner !== null, ctx.now()));
  const conflict = async () => {
    const current = await head();
    return current ? ctx.reply(409, { error: 'conflict', head: publicHead(current, owner !== null, ctx.now()) }) : hidden();
  };
  if (!id(doc) || extra !== undefined || (operation !== undefined && !['content', 'revoke', 'reissue', 'history', 'continue'].includes(operation))) return hidden();
  if (operation === 'history') {
    if (owner === null) return hidden(); // No historical metadata or keys for ANY share token.
    if (method !== 'GET') return fail(405, 'method_not_allowed');
    if (!(await head())) return hidden();
    if (url.search === '') return ctx.reply(200, { versions: (await ctx.store.history(doc, owner)).map(publicVersion) });
    const expected = baseQuery(url);
    if (!expected || [...url.searchParams.keys()].length !== 4 || [...url.searchParams.keys()].some(key => !['generation', 'revision', 'commitId', 'epoch'].includes(key))) return fail(400, 'bad_revision');
    const found = await ctx.store.historyContent(doc, owner, expected);
    return found ? ctx.reply(200, { head: { ...publicVersion(found.row), originalId: found.row.original_id, wrappedKey: JSON.parse(found.row.wrapped_key) as unknown },
      content: JSON.parse(decoder.decode(found.bytes)) as unknown }) : hidden();
  }
  if (operation === 'content') {
    if (method !== 'GET') return fail(405, 'method_not_allowed');
    const expected = baseQuery(url);
    if (!expected) return fail(400, 'bad_revision');
    const result = await ctx.store.content(doc, ctx.authority, expected, ctx.now);
    return result ? ctx.reply(200, { head: publicHead(result.row, owner !== null, ctx.now()), content: JSON.parse(decoder.decode(result.bytes)) as unknown }) : conflict();
  }
  if (url.search !== '' && !(owner !== null && operation === undefined && method === 'GET' && url.search === '?poll=1')) return fail(400, 'bad_query'); // no credentials, ciphertext or grants in URLs
  if (operation === undefined && method === 'GET') {
    const row = await head();
    return row ? replyHead(200, row) : hidden();
  }

  const creating = operation === undefined && method === 'POST';
  const continuing = operation === 'continue' && method === 'POST';
  const newCopy = creating || continuing;
  const saving = operation === undefined && method === 'PUT';
  const revoking = operation === 'revoke' && method === 'POST';
  const reissuing = operation === 'reissue' && method === 'POST';
  if (!newCopy && !saving && !revoking && !reissuing) return fail(405, 'method_not_allowed');
  if (!saving && owner === null) return hidden();

  // Check existing authorization and read-only state before the request body/upload. The
  // store independently rechecks authorization, expiry and expected head in its atomic CAS.
  const current = newCopy ? null : await head();
  if (!newCopy && !current) return hidden();
  if (current?.original_deleted === 1) return conflict();
  if (saving && owner === null && current?.role !== 'edit') return fail(403, 'read_only');
  if (saving && (!current?.role || (current.expires_at ?? 0) <= ctx.now())) return conflict();

  const body = await readJson(ctx, revoking ? 512 : MAX_BODY);
  if (body === 'too-large') return fail(413, 'too_large');
  if (!body) return fail(400, 'bad_document');

  if (revoking && owner !== null) {
    const scope = revokeScope(body);
    if (!scope) return fail(400, 'bad_grant_scope');
    const row = await ctx.store.revoke(doc, owner, scope, ctx.now());
    return row ? replyHead(200, row) : conflict();
  }
  if (!creating && Object.hasOwn(body, 'original')) return fail(400, 'bad_original');
  const expected = newCopy ? undefined : base(body);
  if (!newCopy && !expected) return fail(400, 'bad_revision');
  if (expected && current && !matches(current, expected)) return conflict();
  if (current && current.revision >= LIVE_MAX_REVISION && (saving || reissuing)) return fail(409, 'revision_limit');

  const next = revision(body);
  if (!next) return fail(400, 'bad_ciphertext');
  if (newCopy || reissuing) {
    const newGrant = grant(body, ctx.now());
    if (!newGrant) return fail(400, 'bad_grant');
    // Avoid wrapping a key under a different account's master key during an account switch.
    const keyId = await ctx.ownerKeyId();
    if (!keyId || body.keyId !== keyId) return fail(409, 'wrong_key');

    if (continuing && owner !== null) {
      const source = object(body.source), expectedSource = source && base(source);
      if (!source || Object.keys(source).length !== 6 || !expectedSource || expectedSource.revision !== LIVE_MAX_REVISION ||
          !id(source.id) || source.id === doc || !id(body.generation) || body.generation === expectedSource.generation ||
          next.commitId === expectedSource.commitId || typeof source.originalId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(source.originalId) ||
          doc === source.originalId) return fail(400, 'bad_continuation');
      const prior = await ctx.store.head(source.id, { owner }, ctx.now());
      if (!prior || !matches(prior, expectedSource) || prior.original_id !== source.originalId || prior.token_hash !== null ||
          prior.role !== null || prior.original_deleted !== 0 || prior.wrapped_key === newGrant.wrappedKey) return fail(409, 'cannot_continue');
      if (await ctx.store.ownerCount(owner) >= LIVE_MAX_DOCUMENTS) return fail(409, 'owner_limit');
      const row = await ctx.store.continueFromCap(doc, owner, keyId, body.generation, { ...expectedSource, id: source.id,
        originalId: source.originalId, objectKey: prior.object_key }, next, newGrant, ctx.now);
      return row ? replyHead(201, row) : await ctx.store.ownerCount(owner) >= LIVE_MAX_DOCUMENTS ? fail(409, 'owner_limit') : fail(409, 'cannot_continue');
    }
    if (creating && owner !== null && id(body.generation)) {
      const original = object(body.original);
      if (!original || typeof original.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(original.id) || original.id === doc ||
          !int(original.revision) || original.revision < 1 || original.revision > 999_999_999 ||
          typeof original.fingerprint !== 'string' || !TOKEN_HASH.test(original.fingerprint)) return fail(400, 'bad_original');
      const objectKey = await ctx.originalFence(original.id, original.revision, original.fingerprint);
      if (!objectKey) return fail(409, 'cannot_create');
      const row = await ctx.store.create(doc, owner, keyId, body.generation, { id: original.id, revision: original.revision, objectKey }, next, newGrant, ctx.now);
      if (row) return replyHead(201, row);
      // The insert checks the key too: a rotation (#447) can replace it during the upload.
      return fail(409, await ctx.ownerKeyId() === keyId ? 'cannot_create' : 'wrong_key');
    }
    if (reissuing && owner !== null && expected) {
      const row = await ctx.store.reissue(doc, owner, keyId, expected, next, newGrant, ctx.now);
      return row ? replyHead(200, row) : conflict();
    }
    return fail(400, 'bad_generation');
  }

  if (!expected) return fail(400, 'bad_revision');
  const row = await ctx.store.save(doc, ctx.authority, expected, next, ctx.now);
  return row ? replyHead(200, row) : conflict();
}
