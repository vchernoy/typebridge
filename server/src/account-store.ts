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

export type PutResult = { ok: true; revision: number } | { ok: false; revision: number | null };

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
    const row = await this.db.prepare('SELECT * FROM account_docs WHERE owner_id = ? AND id = ?').bind(userId, id).first<DocRow>();
    if (!row) return null;
    const object = await this.objects.get(row.object_key);
    if (!object) return null;
    return { doc: toDoc(row), content: new Uint8Array(await object.arrayBuffer()) };
  }

  /**
   * Writes revision `base + 1` only if the stored revision is still `base` (0 creates).
   * The new content goes to a fresh R2 key first; the row then switches to it atomically.
   */
  async put(userId: string, id: string, base: number, meta: { wrappedKey: string; sealedTitle: string }, content: Uint8Array, now: number): Promise<PutResult> {
    const revision = base + 1;
    const objectKey = `a/${userId}/${id}/${revision}-${this.randomSuffix()}`;
    await this.objects.put(objectKey, content);
    let previous: { object_key: string } | null = null;
    let won: { revision: number } | null;
    if (base === 0) {
      won = await this.db
        .prepare('INSERT INTO account_docs (owner_id, id, revision, size, wrapped_key, sealed_title, object_key, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?) ON CONFLICT (owner_id, id) DO NOTHING RETURNING revision')
        .bind(userId, id, content.length, meta.wrappedKey, meta.sealedTitle, objectKey, now)
        .first<{ revision: number }>();
    } else {
      previous = await this.db.prepare('SELECT object_key FROM account_docs WHERE owner_id = ? AND id = ? AND revision = ?').bind(userId, id, base).first<{ object_key: string }>();
      won = previous
        ? await this.db
            .prepare('UPDATE account_docs SET revision = ?, size = ?, wrapped_key = ?, sealed_title = ?, object_key = ?, updated_at = ? WHERE owner_id = ? AND id = ? AND revision = ? RETURNING revision')
            .bind(revision, content.length, meta.wrappedKey, meta.sealedTitle, objectKey, now, userId, id, base)
            .first<{ revision: number }>()
        : null;
    }
    if (!won) {
      await this.objects.delete(objectKey).catch(() => undefined);
      const current = await this.db.prepare('SELECT revision FROM account_docs WHERE owner_id = ? AND id = ?').bind(userId, id).first<{ revision: number }>();
      return { ok: false, revision: current?.revision ?? null };
    }
    if (previous) await this.objects.delete(previous.object_key).catch(() => undefined);
    return { ok: true, revision };
  }

  /** Deletes the document only at `revision`, so a delete never discards a newer save. */
  async delete(userId: string, id: string, revision: number): Promise<PutResult> {
    const row = await this.db.prepare('DELETE FROM account_docs WHERE owner_id = ? AND id = ? AND revision = ? RETURNING object_key').bind(userId, id, revision).first<{ object_key: string }>();
    if (!row) {
      const current = await this.db.prepare('SELECT revision FROM account_docs WHERE owner_id = ? AND id = ?').bind(userId, id).first<{ revision: number }>();
      return { ok: false, revision: current?.revision ?? null };
    }
    await this.objects.delete(row.object_key).catch(() => undefined);
    return { ok: true, revision };
  }
}
