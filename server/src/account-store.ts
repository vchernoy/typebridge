/**
 * Storage for documents kept in an account (#435): D1 holds one row per document with its
 * wrapped key and sealed title; R2 holds the sealed content. Writes are compare-and-set on the
 * revision, so a stale write is refused instead of overwriting newer text.
 */
import type { D1Like, R2Like } from './store';
import { liveIncarnationCurrent, validLiveIncarnation } from './live-share-incarnation';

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

export interface KeyRow {
  method: UnlockMethod;
  key_id: string;
  version: number;
  wrapped: string;
}

/** On a conflict: the method's current version (null if absent) and the account's key id. */
export type KeyResult = { ok: true; version: number } | { ok: false; version: number | null; keyId: string | null };

/** `fingerprint` names the exact stored revision (see `fingerprint()`): the written one, or on a refusal the current one. */
/** `wrongKey`: the write named another master key than the account's now (its id, null if none). */
export type PutResult = { ok: true; revision: number; fingerprint: string } | { ok: false; revision: number | null; fingerprint?: string; deletedRevision?: number; quotaExceeded?: true; usedBytes?: number; documentLimit?: 'live' | 'total'; tryAgain?: true; wrongKey?: string | null };

/** A master key replacement (#447): every live document's key wrapped again by the new master key. */
export interface Rotation {
  fromKeyId: string;
  toKeyId: string;
  /** The new master key wrapped by the new recovery code (a stored envelope). */
  recovery: string;
  docs: { id: string; revision: number; wrappedKey: string }[];
}

export type RotateResult = { ok: true; version: number } | { ok: false; reason: 'conflict'; keyId: string | null } | { ok: false; reason: 'live_share' };

/** What a user may store; null means unlimited (the owner plan). */
export interface AccountLimits {
  quotaBytes: number | null;
  /** Live documents. Deleted ones count only toward TOTAL_DOCUMENTS_FACTOR times this. */
  maxDocuments: number | null;
}

/**
 * Live and deleted documents together may be this many times `maxDocuments`. A deleted one keeps
 * its row in account_tombstones, so this bounds what creating and deleting in a loop can store.
 */
export const TOTAL_DOCUMENTS_FACTOR = 5;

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

/**
 * Opaque fingerprint of the immutable R2 object identity; never disclose its path. Every write
 * gets a fresh random object key, so the fingerprint names one exact stored revision: after a
 * database restore, a revision number written again has a different fingerprint (#662).
 */
async function fingerprint(objectKey: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(objectKey)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface LiveSaveBackGuard {
  incarnation: string;
  id: string;
  generation: string;
  revision: number;
  commitId: string;
  epoch: number;
  grantPresent: boolean;
  objectKey: string;
  keyId: string;
}

export class AccountStore {
  constructor(
    private readonly db: D1Like,
    private readonly objects: R2Like,
    private readonly randomSuffix: () => string,
  ) {}

  async keys(userId: string): Promise<KeyRow[]> {
    const { results } = await this.db.prepare('SELECT method, key_id, version, wrapped FROM account_keys WHERE user_id = ? ORDER BY method').bind(userId).all<KeyRow>();
    return results;
  }

  /**
   * Stores the master key wrapped for one unlock method. `base` 0 adds the method (at version 1, or
   * one past its last version if it was removed before); otherwise the stored version must still be `base`. Either way every wrapper must wrap the same key
   * (`keyId`), so the first device to set up an account wins and a second gets a conflict.
   */
  async putKey(userId: string, method: UnlockMethod, keyId: string, wrapped: string, base: number, now: number): Promise<KeyResult> {
    // The account's master key never changes here: every wrapper, the replaced one included, must
    // wrap the same key. Switching keys would need every document key rewrapped first.
    const sameKey = 'NOT EXISTS (SELECT 1 FROM account_keys WHERE user_id = ? AND key_id <> ?)';
    const won =
      base === 0
        ? await this.db
            // A method added again continues after its removed predecessor's last version.
            .prepare(
              `INSERT INTO account_keys (user_id, method, key_id, wrapped, version, updated_at) SELECT ?, ?, ?, ?, COALESCE((SELECT version FROM account_key_tombstones WHERE user_id = ? AND method = ?), 0) + 1, ? WHERE ${sameKey} ON CONFLICT (user_id, method) DO NOTHING RETURNING version`,
            )
            .bind(userId, method, keyId, wrapped, userId, method, now, userId, keyId)
            .first<{ version: number }>()
        : await this.db
            .prepare(`UPDATE account_keys SET key_id = ?, wrapped = ?, version = version + 1, updated_at = ? WHERE user_id = ? AND method = ? AND version = ? AND ${sameKey} RETURNING version`)
            .bind(keyId, wrapped, now, userId, method, base, userId, keyId)
            .first<{ version: number }>();
    if (won) return { ok: true, version: won.version };
    return { ok: false, ...(await this.keyState(userId, method)) };
  }

  /** Removes one unlock method at `version`; refuses to remove the last one, which would lose every document. */
  async deleteKey(userId: string, method: UnlockMethod, version: number): Promise<KeyResult | { ok: false; last: true }> {
    const row = await this.db
      .prepare('DELETE FROM account_keys WHERE user_id = ? AND method = ? AND version = ? AND (SELECT COUNT(*) FROM account_keys WHERE user_id = ?) > 1 RETURNING version')
      .bind(userId, method, version, userId)
      .first<{ version: number }>();
    if (row) return { ok: true, version: row.version };
    const state = await this.keyState(userId, method);
    if (state.version === version) return { ok: false, last: true };
    return { ok: false, ...state };
  }

  /** The account's master key id, or null before set-up. */
  async keyId(userId: string): Promise<string | null> {
    const row = await this.db.prepare('SELECT key_id FROM account_keys WHERE user_id = ? LIMIT 1').bind(userId).first<{ key_id: string }>();
    return row?.key_id ?? null;
  }

  /**
   * Replaces the master key (#447) in one transaction: every live document's key wrapped again,
   * the recovery code's wrapper switched to the new key, and every other unlock method, which
   * wraps the old key, removed. Only if `fromKeyId` is the account's key and `docs` names every
   * live document once, at its current revision; otherwise nothing changes. Asked again after it
   * succeeded (a lost answer), it succeeds again. Refused while the account has Live Share copies,
   * whose keys the old master key wraps.
   */
  async rotate(userId: string, rotation: Rotation, now: number): Promise<RotateResult> {
    if (!this.db.batch) throw new Error('D1 batch is required');
    const docs = JSON.stringify(rotation.docs);
    // Everything is decided by this condition, evaluated before anything changes; each statement
    // repeats it, and the batch is one transaction.
    const ready = `EXISTS (SELECT 1 FROM account_keys WHERE user_id = ?1 AND key_id = ?2)
      AND NOT EXISTS (SELECT 1 FROM account_keys WHERE user_id = ?1 AND key_id <> ?2)
      AND NOT EXISTS (SELECT 1 FROM live_share_docs WHERE owner_id = ?1)
      AND NOT EXISTS (SELECT 1 FROM live_share_versions WHERE owner_id = ?1)
      AND (SELECT COUNT(*) FROM account_docs WHERE owner_id = ?1) = json_array_length(?4)
      AND (SELECT COUNT(DISTINCT json_extract(value, '$.id')) FROM json_each(?4)) = json_array_length(?4)
      AND NOT EXISTS (SELECT 1 FROM json_each(?4) AS j WHERE NOT EXISTS (
        SELECT 1 FROM account_docs AS d WHERE d.owner_id = ?1 AND d.id = json_extract(j.value, '$.id') AND d.revision = json_extract(j.value, '$.revision')))`;
    const [, switched] = await this.db.batch<{ version: number }>([
      // The materialized list drives the join, one primary-key lookup per document; joined to
      // json_each directly, SQLite scans the list once per document (seconds for 2,000).
      this.db
        .prepare(
          `WITH j(id, wrapped) AS MATERIALIZED (SELECT json_extract(value, '$.id'), json_extract(value, '$.wrappedKey') FROM json_each(?4))
           UPDATE account_docs SET wrapped_key = j.wrapped, size = size - length(wrapped_key) + length(j.wrapped)
           FROM j WHERE account_docs.owner_id = ?1 AND account_docs.id = j.id AND ${ready}`,
        )
        .bind(userId, rotation.fromKeyId, rotation.toKeyId, docs),
      this.db
        .prepare(
          `INSERT INTO account_keys (user_id, method, key_id, wrapped, version, updated_at)
           SELECT ?1, 'recovery-code', ?3, ?5, COALESCE((SELECT version FROM account_key_tombstones WHERE user_id = ?1 AND method = 'recovery-code'), 0) + 1, ?6 WHERE ${ready}
           ON CONFLICT (user_id, method) DO UPDATE SET key_id = excluded.key_id, wrapped = excluded.wrapped, version = account_keys.version + 1, updated_at = excluded.updated_at
           RETURNING version`,
        )
        .bind(userId, rotation.fromKeyId, rotation.toKeyId, docs, rotation.recovery, now),
      // Only once the recovery code wraps the new key: the methods that still wrap the old one.
      this.db
        .prepare(`DELETE FROM account_keys WHERE user_id = ?1 AND key_id <> ?3 AND EXISTS (SELECT 1 FROM account_keys WHERE user_id = ?1 AND method = 'recovery-code' AND key_id = ?3)`)
        .bind(userId, rotation.fromKeyId, rotation.toKeyId),
    ]);
    const version = switched?.results[0]?.version;
    if (version !== undefined) return { ok: true, version };
    const keys = await this.keys(userId);
    const recovery = keys.find((key) => key.method === 'recovery-code');
    if (recovery?.key_id === rotation.toKeyId && keys.every((key) => key.key_id === rotation.toKeyId)) return { ok: true, version: recovery.version };
    const live = await this.db.prepare('SELECT (EXISTS (SELECT 1 FROM live_share_docs WHERE owner_id = ?1) OR EXISTS (SELECT 1 FROM live_share_versions WHERE owner_id = ?1)) AS present').bind(userId).first<{ present: number }>();
    if (live?.present) return { ok: false, reason: 'live_share' };
    return { ok: false, reason: 'conflict', keyId: keys[0]?.key_id ?? null };
  }

  private async keyState(userId: string, method: UnlockMethod): Promise<{ version: number | null; keyId: string | null }> {
    const rows = await this.keys(userId);
    return { version: rows.find((row) => row.method === method)?.version ?? null, keyId: rows[0]?.key_id ?? null };
  }

  async list(userId: string): Promise<AccountDoc[]> {
    const { results } = await this.db.prepare('SELECT * FROM account_docs WHERE owner_id = ? ORDER BY updated_at DESC').bind(userId).all<DocRow>();
    return results.map(toDoc);
  }

  /** What the user stores now: documents, deletion records, all bytes and the bytes of documents other than `id`. */
  private async usage(userId: string, id: string): Promise<{ live: number; deleted: number; bytes: number; otherBytes: number }> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS live, COALESCE(SUM(size), 0) AS bytes, COALESCE(SUM(CASE WHEN id <> ? THEN size END), 0) AS otherBytes,
           (SELECT COUNT(*) FROM account_tombstones WHERE owner_id = ?) AS deleted FROM account_docs WHERE owner_id = ?`,
      )
      .bind(id, userId, userId)
      .first<{ live: number; deleted: number; bytes: number; otherBytes: number }>();
    return row ?? { live: 0, deleted: 0, bytes: 0, otherBytes: 0 };
  }

  async get(userId: string, id: string): Promise<{ doc: AccountDoc; content: Uint8Array; fingerprint: string } | null> {
    // A save that lands between the two reads replaces the object; read the row again then.
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = await this.db.prepare('SELECT * FROM account_docs WHERE owner_id = ? AND id = ?').bind(userId, id).first<DocRow>();
      if (!row) return null;
      const object = await this.objects.get(row.object_key);
      if (object) return { doc: toDoc(row), content: new Uint8Array(await object.arrayBuffer()), fingerprint: await fingerprint(row.object_key) };
    }
    return null;
  }

  /** Resolve an exact owner/private revision fingerprint to the internal CAS identity. */
  async resolveFence(userId: string, id: string, revision: number, expected: string): Promise<string | null> {
    const row = await this.db.prepare('SELECT object_key FROM account_docs WHERE owner_id = ? AND id = ? AND revision = ?').bind(userId, id, revision).first<{ object_key: string }>();
    return row && await fingerprint(row.object_key) === expected ? row.object_key : null;
  }

  /**
   * Writes revision `base + 1` only if the stored revision is still `base` and the user stays
   * within `limits`. All checks are part of the one statement that switches the row, so concurrent
   * saves cannot pass them together. The document limits apply to a write that adds a live
   * document, a new or a deleted one; saving a live one is never refused by them. The new content
   * goes to a fresh R2 key first, claimed in account_orphans until a row takes it.
   * The new revision is always `base + 1`: `base` 0 creates a document that never existed, and a
   * deleted one is created again from the revision it was deleted at (a conflict names it).
   * With `keepDeleted` a deleted one stays deleted and the write is a conflict, so a browser can
   * tell an ordinary save from one that means to bring the document back (#616).
   * With `fence` (an object key from `resolveFence`) only that exact stored revision is replaced,
   * so a write from a revision whose history a restore discarded is a conflict even when the
   * revision number has caught up again (#662).
   * With `keyId` the write also needs the account's master key to be that one, checked in the
   * same statement, so a save sealed with a key replaced meanwhile is refused (#447).
   */
  async put(userId: string, id: string, base: number, meta: { wrappedKey: string; sealedTitle: string }, content: Uint8Array, now: number, { quotaBytes, maxDocuments }: AccountLimits, keepDeleted = false, liveGuard?: LiveSaveBackGuard, fence?: string, keyId?: string): Promise<PutResult> {
    if (liveGuard && (base < 1 || !keepDeleted || !validLiveIncarnation(liveGuard.incarnation))) return { ok: false, revision: null };
    if (fence !== undefined && (base < 1 || liveGuard)) return { ok: false, revision: null };
    const guard = liveGuard ? ` AND object_key = ? AND EXISTS (
      SELECT 1 FROM live_share_docs WHERE id = ? AND owner_id = ? AND original_id = ? AND incarnation = ? AND ${liveIncarnationCurrent}
      AND original_deleted = 0 AND generation = ? AND revision = ? AND commit_id = ? AND epoch = ? AND (token_hash IS NOT NULL) = ?
    ) AND EXISTS (SELECT 1 FROM account_keys WHERE user_id = ? AND key_id = ?)` : '';
    const guardParams = liveGuard ? [liveGuard.objectKey, liveGuard.id, userId, id, liveGuard.incarnation, liveGuard.incarnation, liveGuard.generation, liveGuard.revision, liveGuard.commitId, liveGuard.epoch, Number(liveGuard.grantPresent), userId, liveGuard.keyId] : [];
    const revision = base + 1;
    // Everything stored for the document counts: content, wrapped key and sealed title.
    const size = content.length + new TextEncoder().encode(meta.wrappedKey + meta.sealedTitle).length;
    const objectKey = `a/${userId}/${id}/${revision}-${this.randomSuffix()}`;
    await this.db.prepare('INSERT INTO account_orphans (object_key, since) VALUES (?, ?)').bind(objectKey, now).run();
    await this.objects.put(objectKey, content);
    // The quota, and the upload's claim: if a cleanup has fenced or collected the claim (and so
    // may be deleting the object), the row must not take the object.
    const ownKey = keyId === undefined ? '' : ' AND EXISTS (SELECT 1 FROM account_keys WHERE user_id = ? AND key_id = ?)';
    const quota = `(? IS NULL OR (SELECT COALESCE(SUM(size), 0) FROM account_docs WHERE owner_id = ? AND id <> ?) + ? <= ?) AND EXISTS (SELECT 1 FROM account_orphans WHERE object_key = ? AND since > 0)${ownKey}`;
    const quotaValues = [quotaBytes, userId, id, size, quotaBytes, objectKey, ...(keyId === undefined ? [] : [userId, keyId])];
    // The new revision is always base + 1, which the browser sealed the content for. An existing
    // document must be at `base`; an absent one must have been deleted at `base` (0 if never).
    let won =
      base === 0
        ? null
        : await this.db
            .prepare(`UPDATE account_docs SET revision = ?, size = ?, wrapped_key = ?, sealed_title = ?, object_key = ?, updated_at = ? WHERE owner_id = ? AND id = ? AND revision = ?${fence === undefined ? '' : ' AND object_key = ?'} AND ${quota}${guard} RETURNING revision`)
            .bind(revision, size, meta.wrappedKey, meta.sealedTitle, objectKey, now, userId, id, base, ...(fence === undefined ? [] : [fence]), ...quotaValues, ...guardParams)
            .first<{ revision: number }>();
    // The insert adds a live document. A deleted id gives up its deletion record for it, so only an
    // id never stored before adds to the total.
    const maxTotal = maxDocuments === null ? null : maxDocuments * TOTAL_DOCUMENTS_FACTOR;
    const live = '(SELECT COUNT(*) FROM account_docs WHERE owner_id = ?)';
    const hasRoom = `(? IS NULL OR (${live} < ? AND (EXISTS (SELECT 1 FROM account_tombstones WHERE owner_id = ? AND id = ?) OR ${live} + (SELECT COUNT(*) FROM account_tombstones WHERE owner_id = ?) < ?)))`;
    const roomValues = [maxDocuments, userId, maxDocuments, userId, id, userId, userId, maxTotal];
    // Past revision 0 an insert can only bring back a deleted document; a fenced write names a stored one.
    const mayInsert = !liveGuard && fence === undefined && (base === 0 || !keepDeleted);
    if (mayInsert) won ??= await this.db
      .prepare(
        `INSERT INTO account_docs (owner_id, id, revision, size, wrapped_key, sealed_title, object_key, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE COALESCE((SELECT revision FROM account_tombstones WHERE owner_id = ? AND id = ?), 0) = ? AND ${hasRoom} AND ${quota} ON CONFLICT (owner_id, id) DO NOTHING RETURNING revision`,
      )
      .bind(userId, id, revision, size, meta.wrappedKey, meta.sealedTitle, objectKey, now, userId, id, base, ...roomValues, ...quotaValues)
      .first<{ revision: number }>();
    // Whatever happened, release what is no longer needed: the losing object, or the replaced one.
    await this.sweep(now, 0, 10);
    if (won) return { ok: true, revision: won.revision, fingerprint: await fingerprint(objectKey) };
    const state = await this.docState(userId, id);
    const claimed = await this.db.prepare('SELECT 1 AS one FROM account_orphans WHERE object_key = ? AND since > 0').bind(objectKey).first();
    await this.release(objectKey);
    if (!claimed) return { ok: false, ...state, tryAgain: true };
    if (keyId !== undefined) {
      const current = await this.keyId(userId);
      if (current !== keyId) return { ok: false, ...state, wrongKey: current };
    }
    if (liveGuard) return { ok: false, ...state };
    if ((state.revision ?? state.deletedRevision ?? 0) !== base || (!mayInsert && state.revision === null)) return { ok: false, ...state };
    // Same revision number, another stored revision: its history was replaced (#662).
    if (fence !== undefined && state.fingerprint !== await fingerprint(fence)) return { ok: false, ...state };
    // Not a conflict, so a limit refused it. Name the one that is reached; of both document limits
    // the total, since deleting a document would not make room then (#623).
    const { live: liveNow, deleted, bytes, otherBytes } = await this.usage(userId, id);
    if (state.revision === null && maxDocuments !== null && maxTotal !== null) {
      if (state.deletedRevision === undefined && liveNow + deleted >= maxTotal) return { ok: false, ...state, documentLimit: 'total' };
      if (liveNow >= maxDocuments) return { ok: false, ...state, documentLimit: 'live' };
    }
    if (quotaBytes !== null && otherBytes + size > quotaBytes) return { ok: false, ...state, quotaExceeded: true, usedBytes: bytes };
    // Another request made room since: the same save would go through now.
    return { ok: false, ...state, tryAgain: true };
  }

  /** Deletes the document only at `revision`, so a delete never discards a newer save. */
  async delete(userId: string, id: string, revision: number, now: number, keyId?: string): Promise<{ ok: true; revision: number } | { ok: false; revision: number | null; wrongKey?: string | null }> {
    const ownKey = keyId === undefined ? '' : ' AND EXISTS (SELECT 1 FROM account_keys WHERE user_id = ? AND key_id = ?)';
    const row = await this.db.prepare(`DELETE FROM account_docs WHERE owner_id = ? AND id = ? AND revision = ?${ownKey} RETURNING object_key`).bind(userId, id, revision, ...(keyId === undefined ? [] : [userId, keyId])).first<{ object_key: string }>();
    if (!row) {
      if (keyId !== undefined) {
        const current = await this.keyId(userId);
        if (current !== keyId) return { ok: false, revision: null, wrongKey: current };
      }
      const current = await this.db.prepare('SELECT revision FROM account_docs WHERE owner_id = ? AND id = ?').bind(userId, id).first<{ revision: number }>();
      return { ok: false, revision: current?.revision ?? null };
    }
    await this.sweep(now, 0, 10);
    return { ok: true, revision };
  }

  /** The document's current revision and fingerprint, or, when it is absent, the revision it was deleted at. */
  async docState(userId: string, id: string): Promise<{ revision: number | null; fingerprint?: string; deletedRevision?: number }> {
    const current = await this.db.prepare('SELECT revision, object_key FROM account_docs WHERE owner_id = ? AND id = ?').bind(userId, id).first<{ revision: number; object_key: string }>();
    if (current) return { revision: current.revision, fingerprint: await fingerprint(current.object_key) };
    const tombstone = await this.db.prepare('SELECT revision FROM account_tombstones WHERE owner_id = ? AND id = ?').bind(userId, id).first<{ revision: number }>();
    return tombstone ? { revision: null, deletedRevision: tombstone.revision } : { revision: null };
  }

  /**
   * Removes claimed R2 objects that no row uses: those claimed before `now - minAgeMs`, which
   * leaves in-flight uploads alone. A row is dropped only after R2 confirms the delete, so a
   * failure is retried by the next sweep. Two D1 queries per call. Returns how many were removed.
   * The table also records unfinished preview-image uploads (`p/…`); CloudflareStore settles those.
   */
  async sweep(now: number, minAgeMs: number, limit: number): Promise<number> {
    try {
      // Selecting and fencing are one statement: a fenced claim (since = -1) can no longer be taken
      // by a write, so nothing selected here can become a live document's object meanwhile.
      const { results } = await this.db
        .prepare(
          `UPDATE account_orphans SET since = -1 WHERE object_key IN (SELECT object_key FROM account_orphans WHERE since <= ? AND object_key NOT LIKE 'p/%' AND object_key NOT IN (SELECT object_key FROM account_docs) LIMIT ?) RETURNING object_key`,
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
