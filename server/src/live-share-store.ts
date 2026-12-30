/** Disabled-by-default Live Share storage (#692). Creation only verifies an owned private document fence; live edits never write private data. */
import type { D1Like, R2Like } from './store';
import { liveIncarnationCurrent, validLiveIncarnation } from './live-share-incarnation';
export { VERSIONS_MAX as LIVE_HISTORY_MAX, VERSIONS_MAX_BYTES as LIVE_HISTORY_MAX_BYTES } from '../../src/editor/version-policy';

export const LIVE_MAX_DOC_BYTES = 4 * 1024 * 1024;
export const LIVE_MAX_DOCUMENTS = 16;
/** Includes unresolved uploads. A crashed/unknown writer's durable fence cannot safely be
 * aged out; fail closed rather than allowing unbounded orphan metadata. */
export const LIVE_MAX_UPLOAD_CLAIMS = 64;
export const LIVE_MAX_REVISION = 4096;
export const LIVE_MAX_EXPIRY_MS = 7 * 86_400_000;
/** Settled discard retry pacing; uncertain fences retry only after minAgeMs. */
export const LIVE_SWEEP_RETRY_MS = 60_000;
export const LIVE_MAX_SWEEP_KEYS = 500;
export type LiveRole = 'view' | 'edit';
export type LiveAuthority = { owner: string } | { tokenHash: string; admittedOwners: () => readonly string[] };
export interface LiveBase {
  generation: string;
  revision: number;
  commitId: string;
  epoch: number;
}
/** Authorization scope deliberately excludes content revision. */
export interface LiveContinuationSource extends LiveBase { id: string; originalId: string; objectKey: string }
export interface LiveGrantScope { generation: string; epoch: number; originalId: string }
export interface LiveRow {
  incarnation: string;
  id: string;
  owner_id: string;
  original_id: string;
  original_deleted: number;
  continued_from: string | null;
  generation: string;
  revision: number;
  commit_id: string;
  epoch: number;
  token_hash: string | null;
  role: LiveRole | null;
  expires_at: number | null;
  wrapped_key: string;
  object_key: string;
  size: number;
  updated_at: number;
  saved_at: number;
}
export type LiveOwnerListRow = Pick<LiveRow, 'id' | 'original_id' | 'generation' | 'revision' | 'commit_id' | 'epoch' | 'role' | 'expires_at' | 'updated_at' | 'original_deleted'> & { grant_present: number; continued_from: string | null; continued_to: string | null };
export interface LiveVersionInfo {
  doc_id: string;
  generation: string;
  revision: number;
  commit_id: string;
  epoch: number;
  size: number;
  saved_at: number;
  kept_at: number;
}
interface LiveVersionRow extends LiveVersionInfo {
  owner_id: string;
  original_id: string;
  wrapped_key: string;
  object_key: string;
}

export interface LiveRevision {
  commitId: string;
  content: Uint8Array;
}
export interface LiveGrant {
  tokenHash: string;
  role: LiveRole;
  expiresAt: number;
  wrappedKey: string;
}

const authoritySql = (authority: LiveAuthority, write: boolean, now: number) =>
  'owner' in authority
    ? { sql: 'owner_id = ?', params: [authority.owner] }
    : {
        // The existing account invitation list is the sole owner admission. Bind
        // the current list again at each head read and final mutation CAS.
        sql: `original_deleted = 0 AND token_hash = ? AND expires_at > ? AND role ${write ? "= 'edit'" : "IN ('view', 'edit')"} AND owner_id IN (SELECT value FROM json_each(?))`,
        params: [authority.tokenHash, now, JSON.stringify(authority.admittedOwners())],
      };
const baseSql = 'generation = ? AND revision = ? AND commit_id = ? AND epoch = ?';
const baseParams = (base: LiveBase) => [base.generation, base.revision, base.commitId, base.epoch];
const revisionFree = 'NOT EXISTS (SELECT 1 FROM live_share_commits WHERE doc_id = live_share_docs.id AND commit_id = ?)';
const tokenFree = 'NOT EXISTS (SELECT 1 FROM live_share_tokens WHERE token_hash = ?)';
// A successful commit consumes its claim and can prune at most the number of already
// retained versions (the just-replaced head is always kept). Reserve this many discard slots
// in the same CAS, even if fewer actually need pruning.
const historyRoom = '(SELECT COUNT(*) FROM live_share_orphans WHERE owner_id = live_share_docs.owner_id) + (SELECT COUNT(*) FROM live_share_versions WHERE doc_id = live_share_docs.id) <= ?';
const historyClaimLimit = LIVE_MAX_UPLOAD_CLAIMS + 1;
const claimFree = "EXISTS (SELECT 1 FROM live_share_orphans WHERE object_key = ? AND incarnation = ? AND state = 'written')";
const incarnationScope = `incarnation = ? AND ${liveIncarnationCurrent}`;

export class LiveShareStore {
  constructor(
    private readonly db: D1Like,
    private readonly objects: R2Like,
    private readonly objectSuffix: () => string,
    readonly incarnation: string,
  ) {}

  /** Fresh check before live authorization. Missing table/row, invalid config
   * lifecycle trigger absence and D1 failure fail closed. Ordinary writes
   * are independent of it; account discovery may report positive readiness. */
  async ready(): Promise<boolean> {
    if (!validLiveIncarnation(this.incarnation)) return false;
    try { return !!await this.db.prepare(`SELECT 1 WHERE ${liveIncarnationCurrent} AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'live_share_archive_on_original_delete') AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'live_share_original_archive_final')`).bind(this.incarnation).first(); }
    catch { return false; }
  }
  private get scopeParams() { return [this.incarnation, this.incarnation]; }

  async head(id: string, authority: LiveAuthority, now: number, write = false): Promise<LiveRow | null> {
    const auth = authoritySql(authority, write, now);
    return this.db.prepare(`SELECT * FROM live_share_docs WHERE id = ? AND ${auth.sql} AND ${incarnationScope}`).bind(id, ...auth.params, ...this.scopeParams).first<LiveRow>();
  }

  /** Owner-only metadata list. SQL returns no ciphertext, key or token hash;
   * Existing atomic owner cap normally bounds it to 16; a cursor also handles
   * restored over-cap records without silently hiding active links. */
  async byOriginal(owner: string, originalId: string, after: string): Promise<LiveOwnerListRow[]> {
    const { results } = await this.db.prepare(`SELECT d.id, d.original_id, d.generation, d.revision, d.commit_id, d.epoch, d.role, d.expires_at, d.updated_at, d.original_deleted,
      CASE WHEN d.token_hash IS NULL THEN 0 ELSE 1 END AS grant_present,
      (SELECT p.id FROM live_share_docs p WHERE p.id = d.continued_from AND p.owner_id = d.owner_id AND p.original_id = d.original_id AND p.incarnation = d.incarnation) AS continued_from,
      (SELECT n.id FROM live_share_docs n WHERE n.continued_from = d.id AND n.owner_id = d.owner_id AND n.original_id = d.original_id AND n.incarnation = d.incarnation) AS continued_to
      FROM live_share_docs d WHERE d.owner_id = ? AND d.original_id = ? AND d.id > ? AND d.incarnation = ? AND ${liveIncarnationCurrent}
      ORDER BY d.id ASC LIMIT ?`).bind(owner, originalId, after, ...this.scopeParams, LIVE_MAX_DOCUMENTS + 1).all<LiveOwnerListRow>();
    return results;
  }

  /** Read an immutable object, then re-authorize against current D1 state. The last D1 read is the
   * authorization/linearization point; an already authorized response cannot be recalled. */
  async content(id: string, authority: LiveAuthority, base: LiveBase, now: () => number): Promise<{ row: LiveRow; bytes: Uint8Array } | null> {
    const row = await this.head(id, authority, now());
    if (!row || !matches(row, base)) return null;
    const object = await this.objects.get(row.object_key);
    if (!object) return null;
    const bytes = new Uint8Array(await object.arrayBuffer());
    const again = await this.head(id, authority, now());
    if (!again || !matches(again, base) || row.object_key !== again.object_key || bytes.byteLength !== again.size) return null;
    return { row: again, bytes };
  }

  // A restored/moved document cannot expose snapshots from another owner, original,
  // generation, or future revision. Only the owner route calls these methods.
  private static historyJoin = `FROM live_share_versions v JOIN live_share_docs d
    ON v.doc_id = d.id AND v.owner_id = d.owner_id AND v.original_id = d.original_id
    AND v.incarnation = d.incarnation AND v.generation = d.generation AND v.revision < d.revision AND v.epoch <= d.epoch
    WHERE d.id = ? AND d.owner_id = ? AND d.incarnation = ? AND ${liveIncarnationCurrent}`;

  async history(id: string, owner: string): Promise<LiveVersionInfo[]> {
    const { results } = await this.db.prepare(`SELECT v.doc_id, v.generation, v.revision, v.commit_id, v.epoch, v.size, v.saved_at, v.kept_at
      ${LiveShareStore.historyJoin} ORDER BY v.revision DESC`).bind(id, owner, ...this.scopeParams).all<LiveVersionInfo>();
    return results;
  }

  private historical(id: string, owner: string, base: LiveBase): Promise<LiveVersionRow | null> {
    return this.db.prepare(`SELECT v.* ${LiveShareStore.historyJoin}
      AND v.generation = ? AND v.revision = ? AND v.commit_id = ? AND v.epoch = ?`).bind(id, owner, ...this.scopeParams, ...baseParams(base)).first<LiveVersionRow>();
  }

  /** Recheck the retained identity AND owner after obtaining ciphertext. Pruning,
   * generation change or a divergent restored object racing this read fails closed. */
  async historyContent(id: string, owner: string, base: LiveBase): Promise<{ row: LiveVersionRow; bytes: Uint8Array } | null> {
    const row = await this.historical(id, owner, base);
    if (!row) return null;
    const object = await this.objects.get(row.object_key);
    if (!object) return null;
    const bytes = new Uint8Array(await object.arrayBuffer());
    const again = await this.historical(id, owner, base);
    if (!again || row.object_key !== again.object_key || row.wrapped_key !== again.wrapped_key || row.original_id !== again.original_id || bytes.byteLength !== again.size) return null;
    return { row: again, bytes };
  }

  async create(id: string, owner: string, keyId: string, generation: string, original: { id: string; revision: number; objectKey: string }, revision: LiveRevision, grant: LiveGrant, now: () => number): Promise<LiveRow | null> {
    const object = await this.upload(id, owner, revision.content, now());
    const at = now();
    const won = await this.db
      .prepare(`INSERT INTO live_share_docs (id, incarnation, owner_id, original_id, generation, revision, commit_id, epoch, token_hash, role, expires_at, wrapped_key, object_key, size, updated_at, saved_at)
        SELECT ?, ?, ?, ?, ?, 1, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${liveIncarnationCurrent} AND (SELECT COUNT(*) FROM live_share_docs WHERE owner_id = ?) < ? AND ${tokenFree} AND ${claimFree} AND ? > ?
        AND EXISTS (SELECT 1 FROM account_docs WHERE owner_id = ? AND id = ? AND revision = ? AND object_key = ?)
        AND EXISTS (SELECT 1 FROM account_keys WHERE user_id = ? AND key_id = ?)
        ON CONFLICT(id) DO NOTHING RETURNING *`)
      .bind(id, this.incarnation, owner, original.id, generation, revision.commitId, grant.tokenHash, grant.role, grant.expiresAt, grant.wrappedKey, object, revision.content.byteLength, at, at,
        this.incarnation, owner, LIVE_MAX_DOCUMENTS, grant.tokenHash, object, this.incarnation, grant.expiresAt, at, owner, original.id, original.revision, original.objectKey, owner, keyId)
      .first<LiveRow>();
    return this.finish(object, won, at);
  }

  async ownerCount(owner: string): Promise<number> {
    const row = await this.db.prepare('SELECT COUNT(*) AS count FROM live_share_docs WHERE owner_id = ?').bind(owner).first<{ count: number }>();
    return row?.count ?? LIVE_MAX_DOCUMENTS;
  }

  /** One explicit new copy from the exact revoked cap head. Neither the old
   * content/history nor the private original is written. Unique lineage and
   * account slots are checked atomically with the accepted upload claim. */
  async continueFromCap(id: string, owner: string, keyId: string, generation: string, source: LiveContinuationSource, revision: LiveRevision, grant: LiveGrant, now: () => number): Promise<LiveRow | null> {
    const object = await this.upload(id, owner, revision.content, now()), at = now();
    const won = await this.db.prepare(`INSERT INTO live_share_docs (id, incarnation, owner_id, original_id, continued_from, generation, revision, commit_id, epoch,
        token_hash, role, expires_at, wrapped_key, object_key, size, updated_at, saved_at)
      SELECT ?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${liveIncarnationCurrent} AND (SELECT COUNT(*) FROM live_share_docs WHERE owner_id = ?) < ? AND ${tokenFree} AND ${claimFree} AND ? > ?
      AND EXISTS (SELECT 1 FROM live_share_docs WHERE id = ? AND owner_id = ? AND original_id = ? AND incarnation = ? AND ${baseSql}
        AND revision = ? AND original_deleted = 0 AND token_hash IS NULL AND role IS NULL AND object_key = ? AND wrapped_key <> ?)
      AND EXISTS (SELECT 1 FROM account_docs WHERE owner_id = ? AND id = ?)
      AND EXISTS (SELECT 1 FROM account_keys WHERE user_id = ? AND key_id = ?)
      ON CONFLICT DO NOTHING RETURNING *`)
      .bind(id, this.incarnation, owner, source.originalId, source.id, generation, revision.commitId, grant.tokenHash, grant.role, grant.expiresAt,
        grant.wrappedKey, object, revision.content.byteLength, at, at,
        this.incarnation, owner, LIVE_MAX_DOCUMENTS, grant.tokenHash, object, this.incarnation, grant.expiresAt, at,
        source.id, owner, source.originalId, this.incarnation, ...baseParams(source), LIVE_MAX_REVISION, source.objectKey, grant.wrappedKey, owner, source.originalId, owner, keyId)
      .first<LiveRow>();
    return this.finish(object, won, at);
  }

  async save(id: string, authority: LiveAuthority, base: LiveBase, revision: LiveRevision, now: () => number): Promise<LiveRow | null> {
    const candidate = await this.head(id, authority, now(), true);
    if (!candidate || !matches(candidate, base) || candidate.original_deleted !== 0 || candidate.revision >= LIVE_MAX_REVISION) return null;
    const object = await this.upload(id, candidate.owner_id, revision.content, now());
    const at = now();
    const auth = authoritySql(authority, true, at);
    // Even the account owner may save through this path only while the epoch is active.
    // Closed/expired epochs stay unchanged until reissue with fresh ciphertext and keys.
    const won = await this.db
      .prepare(`UPDATE live_share_docs SET revision = revision + 1, commit_id = ?, object_key = ?, size = ?, updated_at = ?, saved_at = ?
        WHERE id = ? AND ${incarnationScope} AND ${baseSql} AND ${auth.sql} AND original_deleted = 0 AND role IS NOT NULL AND expires_at > ?
        AND revision < ? AND ${revisionFree} AND ${claimFree} AND ${historyRoom} RETURNING *`)
      .bind(revision.commitId, object, revision.content.byteLength, at, at, id, ...this.scopeParams, ...baseParams(base), ...auth.params, at,
        LIVE_MAX_REVISION, revision.commitId, object, this.incarnation, historyClaimLimit)
      .first<LiveRow>();
    return this.finish(object, won, at);
  }

  async revoke(id: string, owner: string, scope: LiveGrantScope, now: number): Promise<LiveRow | null> {
    // Authorization CAS is independent of content progress. Whichever guest
    // PUT commits before this statement stays accepted; subsequent PUTs fail
    // their unchanged full-head+grant CAS. Reissue advances epoch, so an old
    // confirmation can never revoke a newly issued link.
    return this.db.prepare(`UPDATE live_share_docs SET token_hash = NULL, role = NULL, expires_at = NULL, updated_at = ?
      WHERE id = ? AND owner_id = ? AND original_id = ? AND ${incarnationScope} AND generation = ? AND epoch = ? AND role IS NOT NULL RETURNING *`)
      .bind(now, id, owner, scope.originalId, ...this.scopeParams, scope.generation, scope.epoch).first<LiveRow>();
  }

  async reissue(id: string, owner: string, keyId: string, base: LiveBase, revision: LiveRevision, grant: LiveGrant, now: () => number): Promise<LiveRow | null> {
    const object = await this.upload(id, owner, revision.content, now());
    const at = now();
    // Reissue advances epoch AND revision even when the logical document did not change. The
    // owner must supply a new ciphertext and wrapped key; the server cannot verify key freshness.
    const won = await this.db.prepare(`UPDATE live_share_docs SET revision = revision + 1, commit_id = ?, epoch = epoch + 1,
        token_hash = ?, role = ?, expires_at = ?, wrapped_key = ?, object_key = ?, size = ?, updated_at = ?, saved_at = ?
      WHERE id = ? AND owner_id = ? AND ${incarnationScope} AND ${baseSql} AND original_deleted = 0 AND (role IS NULL OR expires_at <= ?)
        AND revision < ? AND ${revisionFree} AND ${tokenFree} AND wrapped_key <> ? AND ${claimFree} AND ? > ? AND ${historyRoom}
        AND EXISTS (SELECT 1 FROM account_keys WHERE user_id = ? AND key_id = ?) RETURNING *`)
      .bind(revision.commitId, grant.tokenHash, grant.role, grant.expiresAt, grant.wrappedKey, object, revision.content.byteLength, at, at,
        id, owner, ...this.scopeParams, ...baseParams(base), at, LIVE_MAX_REVISION, revision.commitId, grant.tokenHash, grant.wrappedKey, object, this.incarnation, grant.expiresAt, at, historyClaimLimit, owner, keyId)
      .first<LiveRow>();
    return this.finish(object, won, at);
  }

  private async upload(id: string, owner: string, content: Uint8Array, at: number): Promise<string> {
    if (content.byteLength === 0 || content.byteLength > LIVE_MAX_DOC_BYTES) throw new Error('Live Share size limit');
    const key = `live/${id}/${this.objectSuffix()}`;
    // The cap is enforced in the same statement as the reservation, even for unsuccessful
    // creates using arbitrary document IDs. A successful commit consumes its written claim. History pruning is separately
    // guarded by the CAS, which reserves enough room for every discarded historical object.
    const row = await this.db.prepare(`INSERT INTO live_share_orphans(object_key, incarnation, owner_id, state, since)
      SELECT ?, ?, ?, 'pending', ? WHERE ${liveIncarnationCurrent} AND NOT EXISTS (SELECT 1 FROM live_share_docs WHERE object_key = ?)
      AND NOT EXISTS (SELECT 1 FROM live_share_versions WHERE object_key = ?)
      AND (SELECT COUNT(*) FROM live_share_orphans WHERE owner_id = ?) < ?
      ON CONFLICT(object_key) DO NOTHING RETURNING object_key`).bind(key, this.incarnation, owner, at, this.incarnation, key, key, owner, LIVE_MAX_UPLOAD_CLAIMS).first();
    if (!row) throw new Error('Live Share upload claim unavailable');
    // An exception/termination may leave the outcome of the R2 operation uncertain, so do not
    // remove a pending/fenced record on that path. Future cleanup may repeatedly delete it.
    await this.objects.put(key, content);
    // The put is settled now. If a cleanup already fenced this claim, its earlier DELETE
    // could precede the put; make a durable discard for another delete instead of resurrecting
    // the claim. No other request can move a fenced key into a live document.
    const written = await this.db.prepare(`UPDATE live_share_orphans
      SET state = CASE state WHEN 'pending' THEN 'written' ELSE 'discard' END,
          since = CASE state WHEN 'pending' THEN since ELSE 0 END
      WHERE object_key = ? AND incarnation = ? AND state IN ('pending', 'fenced') RETURNING object_key`).bind(key, this.incarnation).first();
    if (!written) throw new Error('Live Share upload claim missing');
    return key;
  }

  private async finish(object: string, row: LiveRow | null, at: number): Promise<LiveRow | null> {
    if (!row) {
      // No further R2 put is possible from this request: upload() awaited its completion.
      // A competing sweep may already have removed the discard; that is safe for a settled
      // write. Mark any remaining non-live written claim for deletion before attempting R2.
      await this.db.prepare(`UPDATE live_share_orphans SET state = 'discard', since = 0
        WHERE object_key = ? AND incarnation = ? AND state = 'written' AND object_key NOT IN (SELECT object_key FROM live_share_docs) AND object_key NOT IN (SELECT object_key FROM live_share_versions)`).bind(object, this.incarnation).run();
    }
    await this.sweep(at, 0, 10);
    return row;
  }

  /** Bounded claim/fence cleanup. Fresh pending/written uploads are untouched.
   * Aged pending uploads are made permanently uncommittable before an R2
   * delete; their durable fence remains even if a delayed put materializes
   * afterwards. Only a known-settled discard can be forgotten after confirmed
   * deletion. Concurrent sweeps reserve a retry window atomically, not a
   * reusable object name (each upload uses a fresh CSPRNG-generated key).
   * `since` is the last attempt/reservation time for pending/written/fenced,
   * and the next eligible delete time for settled discard (zero = immediate).
   * No bucket listing, expiry-history pruning, or account deletion is done. */
  async sweep(now: number, minAgeMs: number, limit: number): Promise<number> {
    if (!validLiveIncarnation(this.incarnation) || !Number.isSafeInteger(now) || now < 0 || now > Number.MAX_SAFE_INTEGER - LIVE_SWEEP_RETRY_MS ||
        !Number.isSafeInteger(minAgeMs) || minAgeMs < 0 || !Number.isSafeInteger(limit) || limit < 1) return 0;
    try {
      const cutoff = minAgeMs === 0 ? 0 : now - minAgeMs;
      const retryAfter = now + LIVE_SWEEP_RETRY_MS;
      const { results } = await this.db.prepare(`UPDATE live_share_orphans
        SET state = CASE state WHEN 'pending' THEN 'fenced' WHEN 'written' THEN 'discard' ELSE state END,
            since = CASE WHEN state IN ('pending', 'fenced') THEN ? ELSE ? END
        WHERE object_key IN (SELECT object_key FROM live_share_orphans
          WHERE ${incarnationScope} AND ((state = 'discard' AND since <= ?) OR (state <> 'discard' AND ? > 0 AND since <= ?))
            AND object_key GLOB 'live/*/*'
            AND object_key NOT IN (SELECT object_key FROM live_share_docs)
            AND object_key NOT IN (SELECT object_key FROM live_share_versions)
            AND object_key NOT IN (SELECT object_key FROM account_docs)
          ORDER BY since, CASE state WHEN 'discard' THEN 0 WHEN 'written' THEN 1 ELSE 2 END, object_key LIMIT ?)
        RETURNING object_key, state`).bind(now, retryAfter, ...this.scopeParams, now, minAgeMs, cutoff, Math.min(limit, LIVE_MAX_SWEEP_KEYS)).all<{ object_key: string; state: 'discard' | 'fenced' }>();
      if (!results.length) return 0;
      const keys = results.map((row) => row.object_key);
      await this.objects.delete(keys);
      // A fenced writer may settle after selection but before delete; never
      // drop that claim merely because this attempt deleted the key. Match
      // the discard retry stamp too, so an older sweep cannot finalize a
      // newer attempt. All deletes remain scoped to reserved live keys.
      const settled = results.filter((row) => row.state === 'discard').map((row) => row.object_key);
      if (settled.length) await this.db.prepare(`DELETE FROM live_share_orphans
        WHERE ${incarnationScope} AND state = 'discard' AND since = ? AND object_key IN (SELECT value FROM json_each(?))
          AND object_key NOT IN (SELECT object_key FROM live_share_docs)
          AND object_key NOT IN (SELECT object_key FROM live_share_versions)
          AND object_key NOT IN (SELECT object_key FROM account_docs)`).bind(...this.scopeParams, retryAfter, JSON.stringify(settled)).run();
      return keys.length;
    } catch {
      // Claims remain durable; subsequent runs select other eligible keys
      // while this batch cools down, then retry when its time is due.
      return 0;
    }
  }
}

export function matches(row: LiveRow, base: LiveBase): boolean {
  return row.generation === base.generation && row.revision === base.revision && row.commit_id === base.commitId && row.epoch === base.epoch;
}
