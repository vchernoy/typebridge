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
  /** Opt-in public link preview (#514): plain text the author chose to publish; null without one. */
  preview?: LinkPreview | null;
}

/** A link preview's public text (#514). */
export interface LinkPreview {
  title: string;
  /** Empty when the author gave none. */
  description: string;
}

/** The most links, and bytes in them, that may be made without an account in one UTC day. */
export interface DailyLimits {
  links: number;
  bytes: number;
}

/** The UTC day as YYYY-MM-DD. */
const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

export interface Store {
  /** Returns false when the id is already taken. */
  insert(meta: BlobMeta, bytes: Uint8Array): Promise<boolean>;
  /**
   * Adds one link of `size` bytes, made without an account, to the day's total. Returns false, and
   * adds nothing, when that would pass one of the limits.
   */
  countAnonymousLink(size: number, now: number, limits: DailyLimits): Promise<boolean>;
  get(id: string): Promise<{ meta: BlobMeta; bytes: Uint8Array } | null>;
  getMeta(id: string): Promise<BlobMeta | null>;
  delete(id: string): Promise<void>;
  /** Returns false when the blob no longer exists (for example, cleanup removed it first). */
  setExpiry(id: string, expiresAt: number | null): Promise<boolean>;
  /**
   * Stores the link's public preview image (#514); deleted together with the link. Returns false,
   * and keeps no image, when the link or its preview no longer exists by the time the image is written.
   */
  putPreviewImage(id: string, png: Uint8Array, now: number): Promise<boolean>;
  /**
   * Removes the link's public preview, text and image, and keeps the link (#514); does nothing more
   * when there is none. Returns false when the link no longer exists.
   */
  removePreview(id: string, now: number): Promise<boolean>;
  getPreviewImage(id: string): Promise<Uint8Array | null>;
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
  readonly images = new Map<string, Uint8Array>();
  readonly anonymousTotals = new Map<string, { links: number; bytes: number }>();

  async putPreviewImage(id: string, png: Uint8Array): Promise<boolean> {
    if (!this.rows.get(id)?.meta.preview) return false;
    this.images.set(id, png.slice());
    return true;
  }

  async removePreview(id: string): Promise<boolean> {
    const row = this.rows.get(id);
    if (row) row.meta.preview = null;
    this.images.delete(id);
    return row !== undefined;
  }

  async getPreviewImage(id: string): Promise<Uint8Array | null> {
    return this.images.get(id)?.slice() ?? null;
  }

  async insert(meta: BlobMeta, bytes: Uint8Array): Promise<boolean> {
    if (this.rows.has(meta.id)) return false;
    this.rows.set(meta.id, { meta: { ...meta }, bytes: bytes.slice() });
    return true;
  }

  async countAnonymousLink(size: number, now: number, limits: DailyLimits): Promise<boolean> {
    const day = utcDay(now);
    const total = this.anonymousTotals.get(day) ?? { links: 0, bytes: 0 };
    if (total.links + 1 > limits.links || total.bytes + size > limits.bytes) return false;
    this.anonymousTotals.set(day, { links: total.links + 1, bytes: total.bytes + size });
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
    this.images.delete(id);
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
        this.images.delete(id);
        removed++;
      }
    }
    return removed;
  }
}

/* Minimal shapes of the Cloudflare D1 and R2 bindings this store uses. */
export interface D1Like {
  prepare(sql: string): D1StatementLike;
  /** Runs the statements in order as one transaction (D1's `batch`); any error rolls them all back. */
  batch?<T = Record<string, unknown>>(statements: D1StatementLike[]): Promise<{ results: T[] }[]>;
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
  preview_title?: string | null;
  preview_description?: string | null;
}

const fromRow = (row: Row): BlobMeta => ({
  id: row.id,
  ownerId: row.owner_id,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  size: row.size,
  deleteTokenHash: row.delete_token_hash,
  preview: row.preview_title ? { title: row.preview_title, description: row.preview_description ?? '' } : null,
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

  /** The public preview image (#514), next to the ciphertext and removed with it. */
  private imageKey(id: string): string {
    return `p/${id}.png`;
  }

  /**
   * R2 and D1 have no common transaction, so a deletion can remove the image and the row while an
   * upload is in flight. Deletion claims the row before it deletes the image, so an upload that
   * lands after that delete finds the link gone when it looks again, and removes its own image.
   * Removing only the preview works the same way: its text is cleared before the image is deleted.
   * If the Worker dies before it can, the upload's entry in account_orphans remains, and
   * sweepPreviewImages() finishes the job. Each upload has its own entry (`<image key>#<upload>`),
   * so one upload finishing cannot drop the record of another that is still writing.
   */
  async putPreviewImage(id: string, png: Uint8Array, now: number): Promise<boolean> {
    const claim = `${this.imageKey(id)}#${crypto.randomUUID()}`;
    const claimed = await this.db
      .prepare('INSERT INTO account_orphans (object_key, since) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM blobs WHERE id = ? AND deleting = 0 AND preview_title IS NOT NULL) RETURNING object_key')
      .bind(claim, now, id)
      .first();
    if (!claimed) return false;
    await this.blobs.put(this.imageKey(id), png);
    const live = !!(await this.getMeta(id))?.preview;
    // A deletion or preview removal that starts after this look removes the image itself: it is
    // already stored.
    if (!live) await this.blobs.delete(this.imageKey(id));
    await this.db.prepare('DELETE FROM account_orphans WHERE object_key = ?').bind(claim).run();
    return live;
  }

  /**
   * Clears the text first, which hides the image at once, then deletes the image. A failed delete
   * leaves the entry made before it in account_orphans, and sweepPreviewImages() tries again.
   */
  async removePreview(id: string, now: number): Promise<boolean> {
    const claim = `${this.imageKey(id)}#${crypto.randomUUID()}`;
    await this.db.prepare('INSERT INTO account_orphans (object_key, since) VALUES (?, ?)').bind(claim, now).run();
    const row = await this.db
      .prepare('UPDATE blobs SET preview_title = NULL, preview_description = NULL WHERE id = ? AND deleting = 0 RETURNING id')
      .bind(id)
      .first<{ id: string }>();
    try {
      await this.blobs.delete(this.imageKey(id));
      await this.db.prepare('DELETE FROM account_orphans WHERE object_key = ?').bind(claim).run();
    } catch {
      // Left for the scheduled cleanup; nothing serves the image any more.
    }
    return row !== null;
  }

  /**
   * Settles image uploads and preview removals that started at or before `now - minAgeMs` and never
   * finished: the image of a link that is gone or has no preview is deleted, a live link with a
   * preview keeps its image. An entry is dropped only after
   * R2 confirms the delete, so a failure is retried. Two D1 queries per call; returns how many
   * entries were settled.
   */
  async sweepPreviewImages(now: number, minAgeMs: number, limit: number): Promise<number> {
    try {
      const { results } = await this.db
        .prepare(
          `SELECT object_key, EXISTS (SELECT 1 FROM blobs WHERE id = substr(object_key, 3, instr(object_key, '.png#') - 3) AND deleting = 0 AND preview_title IS NOT NULL) AS live
           FROM account_orphans WHERE object_key LIKE 'p/%' AND since <= ? LIMIT ?`,
        )
        .bind(now - minAgeMs, limit)
        .all<{ object_key: string; live: number }>();
      if (results.length === 0) return 0;
      const gone = results.filter((row) => !row.live).map((row) => row.object_key.slice(0, row.object_key.indexOf('#')));
      if (gone.length > 0) await this.blobs.delete([...new Set(gone)]);
      await this.db
        .prepare('DELETE FROM account_orphans WHERE object_key IN (SELECT value FROM json_each(?))')
        .bind(JSON.stringify(results.map((row) => row.object_key)))
        .run();
      return results.length;
    } catch {
      return 0; // Left for the next run.
    }
  }

  async getPreviewImage(id: string): Promise<Uint8Array | null> {
    const object = await this.blobs.get(this.imageKey(id));
    return object ? new Uint8Array(await object.arrayBuffer()) : null;
  }

  async insert(meta: BlobMeta, bytes: Uint8Array): Promise<boolean> {
    try {
      await this.db
        .prepare(
          meta.preview
            ? 'INSERT INTO blobs (id, owner_id, created_at, expires_at, size, delete_token_hash, preview_title, preview_description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            : 'INSERT INTO blobs (id, owner_id, created_at, expires_at, size, delete_token_hash) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(meta.id, meta.ownerId, meta.createdAt, meta.expiresAt, meta.size, meta.deleteTokenHash, ...(meta.preview ? [meta.preview.title, meta.preview.description] : []))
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

  /** One statement checks the limits and adds, so uploads at the same moment cannot pass them together. */
  async countAnonymousLink(size: number, now: number, limits: DailyLimits): Promise<boolean> {
    const row = await this.db
      .prepare(
        `INSERT INTO anonymous_link_totals (day, links, bytes) SELECT ?1, 1, ?2 WHERE 1 <= ?3 AND ?2 <= ?4
         ON CONFLICT (day) DO UPDATE SET links = links + 1, bytes = bytes + ?2 WHERE links + 1 <= ?3 AND bytes + ?2 <= ?4
         RETURNING day`,
      )
      .bind(utcDay(now), size, limits.links, limits.bytes)
      .first();
    return row !== null;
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
    await this.blobs.delete([this.key(id), this.imageKey(id)]);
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

  /**
   * Three D1 queries per call whatever `limit` is, so a cleanup run stays within the per-invocation
   * query limit (50 on the Free plan). Claiming is one atomic UPDATE: an expiry extended before it
   * keeps its blob, and a claimed blob refuses later extensions.
   */
  async deleteExpired(now: number, limit: number): Promise<number> {
    await this.db
      .prepare(
        `UPDATE blobs SET deleting = 1 WHERE id IN (
           SELECT id FROM blobs WHERE deleting = 0 AND expires_at IS NOT NULL AND expires_at <= ? LIMIT ?
         ) AND deleting = 0 AND expires_at IS NOT NULL AND expires_at <= ?`,
      )
      .bind(now, limit, now)
      .run();
    // Also picks up claims whose R2 delete failed in an earlier run.
    const { results } = await this.db.prepare('SELECT id FROM blobs WHERE deleting = 1 LIMIT ?').bind(limit).all<{ id: string }>();
    if (results.length === 0) return 0;
    const ids = results.map((row) => row.id);
    try {
      // Two keys per link (ciphertext and preview image): 500 links stay within R2's 1,000 per call.
      await this.blobs.delete(ids.flatMap((id) => [this.key(id), this.imageKey(id)]));
    } catch {
      return 0; // The claims stay; the next run retries them.
    }
    await this.db
      .prepare('DELETE FROM blobs WHERE deleting = 1 AND id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(ids))
      .run();
    return ids.length;
  }
}
