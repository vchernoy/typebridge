/** Disabled-by-default Live Share storage (#692). No calls into private account document storage. */
import type { D1Like, R2Like } from './store';

export const LIVE_MAX_DOC_BYTES = 4 * 1024 * 1024;
export const LIVE_MAX_DOCUMENTS = 16;
export const LIVE_MAX_REVISION = 4096;
export const LIVE_MAX_EXPIRY_MS = 7 * 86_400_000;
export type LiveRole = 'view' | 'edit';
export type LiveAuthority = { owner: string } | { tokenHash: string };
export interface LiveBase {
  generation: string;
  revision: number;
  commitId: string;
  epoch: number;
}
export interface LiveRow {
  id: string;
  owner_id: string;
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
        sql: `token_hash = ? AND expires_at > ? AND role ${write ? "= 'edit'" : "IN ('view', 'edit')"}`,
        params: [authority.tokenHash, now],
      };
const baseSql = 'generation = ? AND revision = ? AND commit_id = ? AND epoch = ?';
const baseParams = (base: LiveBase) => [base.generation, base.revision, base.commitId, base.epoch];
const revisionFree = 'NOT EXISTS (SELECT 1 FROM live_share_commits WHERE doc_id = live_share_docs.id AND commit_id = ?)';
const tokenFree = 'NOT EXISTS (SELECT 1 FROM live_share_tokens WHERE token_hash = ?)';
const claimFree = 'EXISTS (SELECT 1 FROM live_share_orphans WHERE object_key = ? AND since > 0)';

export class LiveShareStore {
  constructor(
    private readonly db: D1Like,
    private readonly objects: R2Like,
    private readonly objectSuffix: () => string,
  ) {}

  async head(id: string, authority: LiveAuthority, now: number, write = false): Promise<LiveRow | null> {
    const auth = authoritySql(authority, write, now);
    return this.db.prepare(`SELECT * FROM live_share_docs WHERE id = ? AND ${auth.sql}`).bind(id, ...auth.params).first<LiveRow>();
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

  async create(id: string, owner: string, generation: string, revision: LiveRevision, grant: LiveGrant, now: () => number): Promise<LiveRow | null> {
    const object = await this.upload(id, revision.content, now());
    const at = now();
    const won = await this.db
      .prepare(`INSERT INTO live_share_docs (id, owner_id, generation, revision, commit_id, epoch, token_hash, role, expires_at, wrapped_key, object_key, size, updated_at)
        SELECT ?, ?, ?, 1, ?, 1, ?, ?, ?, ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM live_share_docs WHERE owner_id = ?) < ? AND ${tokenFree} AND ${claimFree} AND ? > ?
        ON CONFLICT(id) DO NOTHING RETURNING *`)
      .bind(id, owner, generation, revision.commitId, grant.tokenHash, grant.role, grant.expiresAt, grant.wrappedKey, object, revision.content.byteLength, at,
        owner, LIVE_MAX_DOCUMENTS, grant.tokenHash, object, grant.expiresAt, at)
      .first<LiveRow>();
    return this.finish(object, won, at);
  }

  async save(id: string, authority: LiveAuthority, base: LiveBase, revision: LiveRevision, now: () => number): Promise<LiveRow | null> {
    const object = await this.upload(id, revision.content, now());
    const at = now();
    const auth = authoritySql(authority, true, at);
    // Even the account owner may save through this path only while the epoch is active.
    // Closed/expired epochs stay unchanged until reissue with fresh ciphertext and keys.
    const won = await this.db
      .prepare(`UPDATE live_share_docs SET revision = revision + 1, commit_id = ?, object_key = ?, size = ?, updated_at = ?
        WHERE id = ? AND ${baseSql} AND ${auth.sql} AND role IS NOT NULL AND expires_at > ?
        AND revision < ? AND ${revisionFree} AND ${claimFree} RETURNING *`)
      .bind(revision.commitId, object, revision.content.byteLength, at, id, ...baseParams(base), ...auth.params, at,
        LIVE_MAX_REVISION, revision.commitId, object)
      .first<LiveRow>();
    return this.finish(object, won, at);
  }

  async revoke(id: string, owner: string, base: LiveBase, now: number): Promise<LiveRow | null> {
    // The single compare-and-set statement fences every in-flight anonymous mutation immediately.
    // Keeping the closed revision unchanged lets the owner still recover its ciphertext.
    return this.db.prepare(`UPDATE live_share_docs SET token_hash = NULL, role = NULL, expires_at = NULL, updated_at = ?
      WHERE id = ? AND owner_id = ? AND ${baseSql} AND role IS NOT NULL RETURNING *`)
      .bind(now, id, owner, ...baseParams(base)).first<LiveRow>();
  }

  async reissue(id: string, owner: string, base: LiveBase, revision: LiveRevision, grant: LiveGrant, now: () => number): Promise<LiveRow | null> {
    const object = await this.upload(id, revision.content, now());
    const at = now();
    // Reissue advances epoch AND revision even when the logical document did not change. The
    // owner must supply a new ciphertext and wrapped key; the server cannot verify key freshness.
    const won = await this.db.prepare(`UPDATE live_share_docs SET revision = revision + 1, commit_id = ?, epoch = epoch + 1,
        token_hash = ?, role = ?, expires_at = ?, wrapped_key = ?, object_key = ?, size = ?, updated_at = ?
      WHERE id = ? AND owner_id = ? AND ${baseSql} AND (role IS NULL OR expires_at <= ?)
        AND revision < ? AND ${revisionFree} AND ${tokenFree} AND wrapped_key <> ? AND ${claimFree} AND ? > ? RETURNING *`)
      .bind(revision.commitId, grant.tokenHash, grant.role, grant.expiresAt, grant.wrappedKey, object, revision.content.byteLength, at,
        id, owner, ...baseParams(base), at, LIVE_MAX_REVISION, revision.commitId, grant.tokenHash, grant.wrappedKey, object, grant.expiresAt, at)
      .first<LiveRow>();
    return this.finish(object, won, at);
  }

  private async upload(id: string, content: Uint8Array, at: number): Promise<string> {
    if (content.byteLength === 0 || content.byteLength > LIVE_MAX_DOC_BYTES) throw new Error('Live Share size limit');
    const key = `live/${id}/${this.objectSuffix()}`;
    // INSERT fails on collision rather than replacing the claim. Never overwrite an existing
    // immutable object even if a random suffix collides with a live pointer.
    const row = await this.db.prepare(`INSERT INTO live_share_orphans(object_key, since)
      SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM live_share_docs WHERE object_key = ?)
      ON CONFLICT(object_key) DO NOTHING RETURNING object_key`).bind(key, at, key).first();
    if (!row) throw new Error('Live Share upload claim unavailable');
    await this.objects.put(key, content);
    return key;
  }

  private async finish(object: string, row: LiveRow | null, at: number): Promise<LiveRow | null> {
    if (!row) {
      // No committed revision points at this object. A concurrently fenced upload must not
      // become live, and its own request removes a put that completed after a cleanup began.
      try {
        await this.objects.delete(object);
        await this.db.prepare('DELETE FROM live_share_orphans WHERE object_key = ? AND object_key NOT IN (SELECT object_key FROM live_share_docs)').bind(object).run();
      } catch {
        // Still claimed for the local sweep. A failed or abandoned cleanup is retryable.
      }
    }
    await this.sweep(at, 0, 10);
    return row;
  }

  /** For a future enabled deployment, same bounded claim/fence approach as account storage.
   * No account or short-link objects are considered. No live/share retention cleanup yet. */
  async sweep(now: number, minAgeMs: number, limit: number): Promise<number> {
    try {
      const { results } = await this.db.prepare(`UPDATE live_share_orphans SET since = -1 WHERE object_key IN
        (SELECT object_key FROM live_share_orphans WHERE since <= ? AND object_key NOT IN (SELECT object_key FROM live_share_docs) LIMIT ?)
        RETURNING object_key`).bind(minAgeMs === 0 ? 0 : now - minAgeMs, limit).all<{ object_key: string }>();
      if (!results.length) return 0;
      const keys = results.map((row) => row.object_key);
      await this.objects.delete(keys);
      await this.db.prepare('DELETE FROM live_share_orphans WHERE object_key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(keys)).run();
      return keys.length;
    } catch {
      return 0;
    }
  }
}

export function matches(row: LiveRow, base: LiveBase): boolean {
  return row.generation === base.generation && row.revision === base.revision && row.commit_id === base.commitId && row.epoch === base.epoch;
}
