/**
 * Storage for documents kept in an account (#435): D1 holds one row per document with its
 * wrapped key and sealed title; R2 holds the sealed content. Writes are compare-and-set on the
 * revision, so a stale write is refused instead of overwriting newer text.
 */
import type { D1Like, R2Like } from './store';

export const UNLOCK_METHODS = ['recovery-code', 'passkey-prf', 'passphrase'] as const;
export type UnlockMethod = (typeof UNLOCK_METHODS)[number];

export interface AccountDoc {
  id: string;
  revision: number;
  size: number;
  wrappedKey: string;
  sealedTitle: string;
  updatedAt: number;
}

export type PutResult = { ok: true; revision: number } | { ok: false; revision: number | null; quotaExceeded?: true; usedBytes?: number; expired?: true };

interface DocRow {
  id: string;
  revision: number;
  size: number;
  wrapped_key: string;
  sealed_title: string;
  object_key: string;
  updated_at: number;
}

const toDoc = (row: DocRow): AccountDoc => ({
  id: row.id,
  revision: row.revision,
  size: row.size,
  wrappedKey: row.wrapped_key,
  sealedTitle: row.sealed_title,
  updatedAt: row.updated_at,
});

export class AccountStore {
  constructor(
    private readonly db: D1Like,
    private readonly objects: R2Like,
    private readonly randomSuffix: () => string,
  ) {}

  async keys(userId: string): Promise<{ method: UnlockMethod; wrapped: string }[]> {
    const { results } = await this.db.prepare('SELECT method, wrapped FROM account_keys WHERE user_id = ? ORDER BY method').bind(userId).all<{ method: UnlockMethod; wrapped: string }>();
    return results;
  }

  async putKey(userId: string, method: UnlockMethod, wrapped: string, now: number): Promise<void> {
    await this.db
      .prepare('INSERT INTO account_keys (user_id, method, wrapped, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, method) DO UPDATE SET wrapped = excluded.wrapped, updated_at = excluded.updated_at')
      .bind(userId, method, wrapped, now)
      .run();
  }

  /** Removes one unlock method; refuses to remove the last one, which would lose every document. */
  async deleteKey(userId: string, method: UnlockMethod): Promise<'deleted' | 'missing' | 'last'> {
    const row = await this.db
      .prepare('DELETE FROM account_keys WHERE user_id = ? AND method = ? AND (SELECT COUNT(*) FROM account_keys WHERE user_id = ?) > 1 RETURNING method')
      .bind(userId, method, userId)
      .first<{ method: string }>();
    if (row) return 'deleted';
    const exists = await this.db.prepare('SELECT 1 AS one FROM account_keys WHERE user_id = ? AND method = ?').bind(userId, method).first();
    return exists ? 'last' : 'missing';
  }

  async list(userId: string): Promise<AccountDoc[]> {
    const { results } = await this.db.prepare('SELECT * FROM account_docs WHERE owner_id = ? ORDER BY updated_at DESC').bind(userId).all<DocRow>();
    return results.map(toDoc);
  }

  async usedBytes(userId: string): Promise<number> {
    const row = await this.db.prepare('SELECT COALESCE(SUM(size), 0) AS used FROM account_docs WHERE owner_id = ?').bind(userId).first<{ used: number }>();
    return row?.used ?? 0;
  }

  async get(userId: string, id: string): Promise<{ doc: AccountDoc; content: Uint8Array } | null> {
    // A save that lands between the two reads replaces the object; read the row again then.
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = await this.db.prepare('SELECT * FROM account_docs WHERE owner_id = ? AND id = ?').bind(userId, id).first<DocRow>();
      if (!row) return null;
      const object = await this.objects.get(row.object_key);
      if (object) return { doc: toDoc(row), content: new Uint8Array(await object.arrayBuffer()) };
    }
    return null;
  }

  /**
   * Writes revision `base + 1` only if the stored revision is still `base` and, when
   * `quotaBytes` is set, the user's documents stay within it. Both checks are part of the one
   * statement that switches the row, so concurrent saves cannot pass them together. The new
   * content goes to a fresh R2 key first, claimed in account_orphans until a row takes it.
   * `base` 0 creates the document, at revision 1 or, if it was deleted before, one past the
   * deleted revision.
   */
  async put(userId: string, id: string, base: number, meta: { wrappedKey: string; sealedTitle: string }, content: Uint8Array, now: number, quotaBytes: number | null): Promise<PutResult> {
    const revision = base + 1;
    // Everything stored for the document counts: content, wrapped key and sealed title.
    const size = content.length + new TextEncoder().encode(meta.wrappedKey + meta.sealedTitle).length;
    const objectKey = `a/${userId}/${id}/${revision}-${this.randomSuffix()}`;
    await this.db.prepare('INSERT INTO account_orphans (object_key, since) VALUES (?, ?)').bind(objectKey, now).run();
    await this.objects.put(objectKey, content);
    // The quota, and the upload's claim: if a cleanup has fenced or collected the claim (and so
    // may be deleting the object), the row must not take the object.
    const quota = '(? IS NULL OR (SELECT COALESCE(SUM(size), 0) FROM account_docs WHERE owner_id = ? AND id <> ?) + ? <= ?) AND EXISTS (SELECT 1 FROM account_orphans WHERE object_key = ? AND since > 0)';
    const quotaValues = [quotaBytes, userId, id, size, quotaBytes, objectKey];
    const won =
      base === 0
        ? await this.db
            // A recreated document continues after its deleted predecessor's last revision.
            .prepare(
              `INSERT INTO account_docs (owner_id, id, revision, size, wrapped_key, sealed_title, object_key, updated_at) SELECT ?, ?, COALESCE((SELECT revision FROM account_tombstones WHERE owner_id = ? AND id = ?), 0) + 1, ?, ?, ?, ?, ? WHERE ${quota} ON CONFLICT (owner_id, id) DO NOTHING RETURNING revision`,
            )
            .bind(userId, id, userId, id, size, meta.wrappedKey, meta.sealedTitle, objectKey, now, ...quotaValues)
            .first<{ revision: number }>()
        : await this.db
            .prepare(`UPDATE account_docs SET revision = ?, size = ?, wrapped_key = ?, sealed_title = ?, object_key = ?, updated_at = ? WHERE owner_id = ? AND id = ? AND revision = ? AND ${quota} RETURNING revision`)
            .bind(revision, size, meta.wrappedKey, meta.sealedTitle, objectKey, now, userId, id, base, ...quotaValues)
            .first<{ revision: number }>();
    // Whatever happened, release what is no longer needed: the losing object, or the replaced one.
    await this.sweep(now, 0, 10);
    if (won) return { ok: true, revision: won.revision };
    const current = await this.db.prepare('SELECT revision FROM account_docs WHERE owner_id = ? AND id = ?').bind(userId, id).first<{ revision: number }>();
    const claimed = await this.db.prepare('SELECT 1 AS one FROM account_orphans WHERE object_key = ? AND since > 0').bind(objectKey).first();
    await this.release(objectKey);
    if (!claimed) return { ok: false, revision: current?.revision ?? null, expired: true };
    if ((current?.revision ?? 0) === base) return { ok: false, revision: current?.revision ?? null, quotaExceeded: true, usedBytes: await this.usedBytes(userId) };
    return { ok: false, revision: current?.revision ?? null };
  }

  /** Deletes the document only at `revision`, so a delete never discards a newer save. */
  async delete(userId: string, id: string, revision: number, now: number): Promise<PutResult> {
    const row = await this.db.prepare('DELETE FROM account_docs WHERE owner_id = ? AND id = ? AND revision = ? RETURNING object_key').bind(userId, id, revision).first<{ object_key: string }>();
    if (!row) {
      const current = await this.db.prepare('SELECT revision FROM account_docs WHERE owner_id = ? AND id = ?').bind(userId, id).first<{ revision: number }>();
      return { ok: false, revision: current?.revision ?? null };
    }
    await this.sweep(now, 0, 10);
    return { ok: true, revision };
  }

  /**
   * Removes claimed R2 objects that no row uses: those claimed before `now - minAgeMs`, which
   * leaves in-flight uploads alone. A row is dropped only after R2 confirms the delete, so a
   * failure is retried by the next sweep. Two D1 queries per call. Returns how many were removed.
   */
  async sweep(now: number, minAgeMs: number, limit: number): Promise<number> {
    try {
      // Selecting and fencing are one statement: a fenced claim (since = -1) can no longer be taken
      // by a write, so nothing selected here can become a live document's object meanwhile.
      const { results } = await this.db
        .prepare(
          'UPDATE account_orphans SET since = -1 WHERE object_key IN (SELECT object_key FROM account_orphans WHERE since <= ? AND object_key NOT IN (SELECT object_key FROM account_docs) LIMIT ?) RETURNING object_key',
        )
        .bind(minAgeMs === 0 ? 0 : now - minAgeMs, limit)
        .all<{ object_key: string }>();
      if (results.length === 0) return 0;
      const keys = results.map((row) => row.object_key);
      await this.objects.delete(keys);
      await this.db.prepare('DELETE FROM account_orphans WHERE object_key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(keys)).run();
      return keys.length;
    } catch {
      return 0; // Left for the scheduled cleanup.
    }
  }

  private async release(objectKey: string): Promise<void> {
    try {
      await this.objects.delete(objectKey);
      await this.db.prepare('DELETE FROM account_orphans WHERE object_key = ? AND object_key NOT IN (SELECT object_key FROM account_docs)').bind(objectKey).run();
    } catch {
      // Still claimed: the scheduled cleanup removes it once it is old enough.
    }
  }
}
