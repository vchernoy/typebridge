/**
 * Storage for short-link blobs (#425): a metadata row plus the ciphertext.
 * The server never sees a key, so nothing stored here can decrypt a document.
 */

export interface BlobMeta {
  id: string;
  /** 'owner' for blobs created with the owner key; null for anonymous ones. */
  ownerId: string | null;
  createdAt: number;
  /** Milliseconds since the epoch; null means the blob never expires. */
  expiresAt: number | null;
  size: number;
  deleteTokenHash: string;
}

export interface Store {
  /** Returns false when the id is already taken. */
  insert(meta: BlobMeta, bytes: Uint8Array): Promise<boolean>;
  get(id: string): Promise<{ meta: BlobMeta; bytes: Uint8Array } | null>;
  getMeta(id: string): Promise<BlobMeta | null>;
  delete(id: string): Promise<void>;
  /** Returns false when the blob no longer exists (for example, cleanup removed it first). */
  setExpiry(id: string, expiresAt: number | null): Promise<boolean>;
  /**
   * Deletes up to `limit` blobs that expired at or before `now`; returns how many. Each blob is
   * removed only if it is still expired at the moment of deletion, so an expiry extended while
   * cleanup runs keeps its blob.
   */
  deleteExpired(now: number, limit: number): Promise<number>;
}

/** In-memory store for tests and local development. */
export class MemoryStore implements Store {
  readonly rows = new Map<string, { meta: BlobMeta; bytes: Uint8Array }>();

  async insert(meta: BlobMeta, bytes: Uint8Array): Promise<boolean> {
    if (this.rows.has(meta.id)) return false;
    this.rows.set(meta.id, { meta: { ...meta }, bytes: bytes.slice() });
    return true;
  }

  async get(id: string) {
    const row = this.rows.get(id);
    return row ? { meta: { ...row.meta }, bytes: row.bytes.slice() } : null;
  }

  async getMeta(id: string) {
    const row = this.rows.get(id);
    return row ? { ...row.meta } : null;
  }

  async delete(id: string): Promise<void> {
    this.rows.delete(id);
  }

  async setExpiry(id: string, expiresAt: number | null): Promise<boolean> {
    const row = this.rows.get(id);
    if (row) row.meta.expiresAt = expiresAt;
    return row !== undefined;
  }

  async deleteExpired(now: number, limit: number): Promise<number> {
    let removed = 0;
    for (const [id, row] of this.rows) {
      if (removed >= limit) break;
      if (row.meta.expiresAt !== null && row.meta.expiresAt <= now) {
        this.rows.delete(id);
        removed++;
      }
    }
    return removed;
  }
}

/* Minimal shapes of the Cloudflare D1 and R2 bindings this store uses. */
export interface D1Like {
  prepare(sql: string): D1StatementLike;
}
export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
export interface R2Like {
  put(key: string, value: Uint8Array): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(keys: string | string[]): Promise<void>;
}

interface Row {
  id: string;
  owner_id: string | null;
  created_at: number;
  expires_at: number | null;
  size: number;
  delete_token_hash: string;
}

const fromRow = (row: Row): BlobMeta => ({
  id: row.id,
  ownerId: row.owner_id,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  size: row.size,
  deleteTokenHash: row.delete_token_hash,
});

/** D1 holds the metadata, R2 the ciphertext under `s/<id>`. */
export class CloudflareStore implements Store {
  constructor(
    private readonly db: D1Like,
    private readonly blobs: R2Like,
  ) {}

  private key(id: string): string {
    return `s/${id}`;
  }

  async insert(meta: BlobMeta, bytes: Uint8Array): Promise<boolean> {
    try {
      await this.db
        .prepare('INSERT INTO blobs (id, owner_id, created_at, expires_at, size, delete_token_hash) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(meta.id, meta.ownerId, meta.createdAt, meta.expiresAt, meta.size, meta.deleteTokenHash)
        .run();
    } catch (error) {
      if (String(error).includes('UNIQUE')) return false;
      throw error;
    }
    try {
      await this.blobs.put(this.key(meta.id), bytes);
    } catch (error) {
      await this.db.prepare('DELETE FROM blobs WHERE id = ?').bind(meta.id).run();
      throw error;
    }
    return true;
  }

  async getMeta(id: string): Promise<BlobMeta | null> {
    // A row claimed for deletion is already gone as far as readers and the owner are concerned.
    const row = await this.db.prepare('SELECT * FROM blobs WHERE id = ? AND deleting = 0').bind(id).first<Row>();
    return row ? fromRow(row) : null;
  }

  async get(id: string) {
    const meta = await this.getMeta(id);
    if (!meta) return null;
    const object = await this.blobs.get(this.key(id));
    if (!object) return null;
    return { meta, bytes: new Uint8Array(await object.arrayBuffer()) };
  }

  /**
   * Deletion is claim → R2 → row. The claimed row hides the blob at once, refuses expiry
   * changes, and stays until the ciphertext is gone, so a failed R2 delete is retried by cleanup.
   */
  private async finishDeletion(id: string): Promise<void> {
    await this.blobs.delete(this.key(id));
    await this.db.prepare('DELETE FROM blobs WHERE id = ? AND deleting = 1').bind(id).run();
  }

  async delete(id: string): Promise<void> {
    await this.db.prepare('UPDATE blobs SET deleting = 1 WHERE id = ?').bind(id).run();
    await this.finishDeletion(id);
  }

  async setExpiry(id: string, expiresAt: number | null): Promise<boolean> {
    const row = await this.db
      .prepare('UPDATE blobs SET expires_at = ? WHERE id = ? AND deleting = 0 RETURNING id')
      .bind(expiresAt, id)
      .first<{ id: string }>();
    return row !== null;
  }

  async deleteExpired(now: number, limit: number): Promise<number> {
    const { results } = await this.db
      .prepare('SELECT id, deleting FROM blobs WHERE deleting = 1 OR (expires_at IS NOT NULL AND expires_at <= ?) LIMIT ?')
      .bind(now, limit)
      .all<{ id: string; deleting: number }>();
    let removed = 0;
    for (const { id, deleting } of results) {
      if (!deleting) {
        // Re-check expiry in the statement that claims the row: a concurrent PATCH that
        // extended the blob makes this a no-op, and its ciphertext is kept.
        const claimed = await this.db
          .prepare('UPDATE blobs SET deleting = 1 WHERE id = ? AND deleting = 0 AND expires_at IS NOT NULL AND expires_at <= ? RETURNING id')
          .bind(id, now)
          .first<{ id: string }>();
        if (!claimed) continue;
      }
      try {
        await this.finishDeletion(id);
        removed++;
      } catch {
        // The claim stays; the next run retries this blob.
      }
    }
    return removed;
  }
}
