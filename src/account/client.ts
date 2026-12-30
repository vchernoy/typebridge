/**
 * The browser's client for the account API (#435, server/src/account-api.ts). It moves only
 * ciphertext and wrapped keys; encryption lives in keys.ts and session.ts. Nothing here runs
 * unless the account API is configured and someone uses an account feature.
 */
import type { ShortExpiry } from '../editor/short-link';
import type { Sealed, UnlockMethod, WrappedMasterKey } from './keys';
import { readLiveJson } from './live-share-transport';
import { liveClientSiteOrigin, trustedLiveApi } from './live-api-origin';

/** The API base, e.g. https://api.typebridge.net/api/v1. Empty until accounts are switched on: then no account UI is shown. */
export const ACCOUNT_API: string = (import.meta.env.VITE_ACCOUNT_API as string | undefined) ?? '';

export function accountsAvailable(api = ACCOUNT_API): boolean {
  return api !== '';
}

/** Supplies the session token of whoever is signed in, or null when nobody is. */
export type TokenSource = () => Promise<string | null>;
/** Optional caller-owned fence checked synchronously immediately before dispatch.
 * Ordinary account callers omit it; live actions preserve their captured unlock. */
export type AccountDispatchGuard = () => boolean;

export interface StoredKey {
  method: UnlockMethod;
  keyId: string;
  version: number;
  wrapped: WrappedMasterKey;
}

export interface DocSummary {
  id: string;
  revision: number;
  size: number;
  updatedAt: number;
  wrappedKey: Sealed;
  sealedTitle: Sealed;
}

export interface StoredDoc extends DocSummary {
  content: Sealed;
  fingerprint?: string;
}

export interface DocList {
  docs: DocSummary[];
  usedBytes: number;
  /** Null for accounts without a quota. */
  quotaBytes: number | null;
  /** Positive server proof for this authenticated document listing. */
  liveShareAvailable?: boolean;
}

/** What the server said when it refused a request. */
export class AccountError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly body: Record<string, unknown>,
  ) {
    super(`Account request failed: ${code} (${status})`);
    this.name = 'AccountError';
  }
}

/** Guarded Save Back may have committed, but its success acknowledgement cannot
 * establish that. Reread the bound original; never retry the stale confirmation. */
export class LiveSaveBackAcknowledgementError extends Error {
  constructor() {
    super('Save Back acknowledgement unknown; reread the original before deciding');
    this.name = 'LiveSaveBackAcknowledgementError';
  }
}

/** A compare-and-set write lost: someone else changed it first. */
export class ConflictError extends AccountError {
  constructor(body: Record<string, unknown>) {
    super(409, 'conflict', body);
    this.name = 'ConflictError';
  }
  /** The stored revision or version now, or null if it no longer exists. */
  get current(): number | null {
    const value = this.body.revision ?? this.body.version;
    return typeof value === 'number' ? value : null;
  }
  /** For a document that was deleted: the revision to create it again from. */
  get deletedRevision(): number | undefined {
    return typeof this.body.deletedRevision === 'number' ? this.body.deletedRevision : undefined;
  }
  /** For a fenced document write: the fingerprint of the stored revision now (#662). */
  get fingerprint(): string | undefined {
    return typeof this.body.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(this.body.fingerprint) ? this.body.fingerprint : undefined;
  }
  /** For a key: the id of the account's master key. */
  get keyId(): string | null {
    return typeof this.body.keyId === 'string' ? this.body.keyId : null;
  }
}

/** Only the disabled Live Share adapter supplies this additional CAS guard. */
export interface LiveAccountGuard {
  id: string;
  generation: string;
  revision: number;
  commitId: string;
  epoch: number;
  grantPresent: boolean;
  fingerprint: string;
}

export class AccountClient {
  constructor(
    private readonly api: string,
    private readonly token: TokenSource,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  private async request<T>(method: string, path: string, body?: unknown, live?: { signal?: AbortSignal }, guard?: AccountDispatchGuard): Promise<T> {
    const checkDispatch = () => {
      if (live?.signal?.aborted) throw new Error('Live request cancelled');
      if (guard && !guard()) throw new AccountError(401, 'locked_before_dispatch', {});
    };
    checkDispatch();
    const siteOrigin = live ? liveClientSiteOrigin(this.api) : undefined;
    const base = live ? trustedLiveApi(siteOrigin!, this.api) : this.api.replace(/\/$/, '');
    const token = await this.token();
    if (!token) throw new AccountError(401, 'not_signed_in', {});
    checkDispatch();
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    // Token acquisition (and sealing before request) can yield while the account locks.
    // No await between this final guard and the network dispatch.
    checkDispatch();
    const response = await this.fetchImpl(`${base}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: serialized,
      credentials: 'omit',
      cache: 'no-store',
      ...(live ? { signal: live.signal, mode: new URL(base).origin === siteOrigin ? 'same-origin' as const : 'cors' as const, redirect: 'error' as const, referrerPolicy: 'no-referrer' as const } : {}),
    });
    let parsed: Record<string, unknown>;
    try {
      if (live) {
        const value = await readLiveJson(response);
        parsed = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
        // A live conflict is an instruction to reread; never copy returned owner
        // envelopes or arbitrary error payloads into diagnostic/error objects.
        if (!response.ok) parsed = { error: typeof parsed.error === 'string' && /^[a-z_]{1,40}$/.test(parsed.error) ? parsed.error : 'http_error' };
      } else {
        const text = await response.text();
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      }
    } catch {
      parsed = {}; // Not JSON: a proxy or platform error page.
    }
    if (response.status === 409 && parsed.error === 'conflict') throw new ConflictError(parsed);
    if (!response.ok) throw new AccountError(response.status, typeof parsed.error === 'string' ? parsed.error : 'http_error', parsed);
    return parsed as T;
  }

  /** The signed-in user's id; also checks that sign-in works end to end. */
  async me(): Promise<string> {
    return (await this.request<{ userId: string }>('GET', 'me')).userId;
  }

  /** The user's plan and the short-link expiries it allows (#435); unknown entries are dropped. */
  async plan(): Promise<{ plan: string; shortLinkExpiries: ShortExpiry[] }> {
    const body = await this.request<{ plan?: unknown; shortLinkExpiries?: unknown }>('GET', 'me');
    const expiries = Array.isArray(body.shortLinkExpiries) ? body.shortLinkExpiries : [];
    return {
      plan: typeof body.plan === 'string' ? body.plan : 'free',
      shortLinkExpiries: expiries.filter((item): item is ShortExpiry => item === 'never' || (Number.isInteger(item) && (item as number) > 0)),
    };
  }

  async keys(guard?: AccountDispatchGuard): Promise<StoredKey[]> {
    return (await this.request<{ keys: StoredKey[] }>('GET', 'account/keys', undefined, guard ? {} : undefined, guard)).keys;
  }

  /** Adds a method (`base` 0) or replaces it at `base`; returns the new version. */
  async putKey(wrapped: WrappedMasterKey, keyId: string, base: number): Promise<number> {
    return (await this.request<{ version: number }>('PUT', `account/keys/${wrapped.method}?base=${base}`, { keyId, wrapped })).version;
  }

  /** Removes the method at `version`, only from the account whose master key is `keyId`. */
  async deleteKey(method: UnlockMethod, version: number, keyId: string): Promise<void> {
    await this.request('DELETE', `account/keys/${method}?version=${version}&key=${encodeURIComponent(keyId)}`);
  }

  /**
   * Replaces the account's master key `fromKeyId` with `toKeyId` (#447): `recovery` wraps the new
   * key, `docs` holds every live document's key wrapped by it. ConflictError when the account's
   * key is not `fromKeyId` (its `keyId` names it) or the documents changed; returns the recovery
   * code's new version.
   */
  async rotate(body: { fromKeyId: string; toKeyId: string; recovery: WrappedMasterKey; docs: { id: string; revision: number; wrappedKey: Sealed }[] }): Promise<number> {
    return (await this.request<{ version: number }>('POST', 'account/rotate', body)).version;
  }

  async list(): Promise<DocList> {
    return this.request<DocList>('GET', 'account/docs');
  }

  /** The stored document, or null if there is none. */
  async get(id: string, guard?: AccountDispatchGuard): Promise<StoredDoc | null> {
    try {
      return await this.request<StoredDoc>('GET', `account/docs/${encodeURIComponent(id)}`, undefined, guard ? {} : undefined, guard);
    } catch (error) {
      if (error instanceof AccountError && error.status === 404) return null;
      throw error;
    }
  }

  /**
   * Writes revision `base + 1`, sealed under master key `keyId`; throws ConflictError when the
   * stored revision is not `base`, and AccountError `wrong_key` when `keyId` is not the signed-in
   * account's key (say, the person switched accounts meanwhile). A deleted document is created
   * again from the revision it was deleted at, unless `keepDeleted` makes that a conflict too.
   */
  async put(id: string, base: number, keyId: string, body: { wrappedKey: Sealed; sealedTitle: Sealed; content: Sealed }, keepDeleted = false, liveSaveBack?: LiveAccountGuard, guard?: AccountDispatchGuard): Promise<number> {
    const ack = await this.request<{ revision: number }>('PUT', `account/docs/${encodeURIComponent(id)}?base=${base}&key=${encodeURIComponent(keyId)}${keepDeleted ? '&keepDeleted=1' : ''}`, { ...body, ...(liveSaveBack ? { liveSaveBack } : {}) }, liveSaveBack ? {} : undefined, guard);
    // Ordinary #446 saves use their locally sealed revision even if an ACK's
    // number is wrong. The explicit guarded Save Back has a stricter contract.
    if (liveSaveBack && (!ack || typeof ack !== 'object' || Array.isArray(ack) || Object.keys(ack).length !== 1 ||
        !Number.isSafeInteger(ack.revision) || ack.revision !== base + 1)) throw new LiveSaveBackAcknowledgementError();
    return ack.revision;
  }

  /**
   * Like `put`, but replaces only the exact stored revision `fence` names (its fingerprint from
   * a read or an earlier write), or with `fence` null nothing more than `put` checks (#662).
   * Returns the new revision and, from a server that knows fences, its fingerprint; a
   * ConflictError carries the current one.
   */
  async putFenced(id: string, base: number, keyId: string, body: { wrappedKey: Sealed; sealedTitle: Sealed; content: Sealed }, keepDeleted: boolean, fence: string | null): Promise<{ revision: number; fingerprint?: string }> {
    const ack = await this.request<{ revision: number; fingerprint?: unknown }>('PUT', `account/docs/${encodeURIComponent(id)}?base=${base}&key=${encodeURIComponent(keyId)}${keepDeleted ? '&keepDeleted=1' : ''}&fence=${fence !== null && base > 0 ? fence : 'new'}`, body);
    return { revision: ack.revision, ...(typeof ack.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(ack.fingerprint) ? { fingerprint: ack.fingerprint } : {}) };
  }

  /** Owner-only bounded metadata; no guest capability or wrapped key. */
  async liveOwnerCopies(originalId: string, after?: string, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<unknown> {
    return this.request('GET', `live/by-original/${encodeURIComponent(originalId)}${after ? '?after=' + encodeURIComponent(after) : ''}`, undefined, { signal }, guard);
  }

  /** Owner-only exact live working-copy read; the caller validates/decrypts the response. */
  async liveOwnerContent(id: string, base: { generation: string; revision: number; commitId: string; epoch: number }, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<unknown> {
    const params = new URLSearchParams({ generation: base.generation, revision: String(base.revision), commitId: base.commitId, epoch: String(base.epoch) });
    return this.request('GET', `live/${encodeURIComponent(id)}/content?${params}`, undefined, { signal }, guard);
  }

  /** Owner-only retained history list or exact historical ciphertext; no live capability. */
  async liveOwnerHistory(id: string, base?: { generation: string; revision: number; commitId: string; epoch: number }, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<unknown> {
    const query = base ? '?' + new URLSearchParams({ generation: base.generation, revision: String(base.revision), commitId: base.commitId, epoch: String(base.epoch) }) : '';
    return this.request('GET', `live/${encodeURIComponent(id)}/history${query}`, undefined, { signal }, guard);
  }

  async liveOwnerHead(id: string, signal?: AbortSignal, guard?: AccountDispatchGuard, polling = false): Promise<unknown> {
    return this.request('GET', `live/${encodeURIComponent(id)}${polling ? '?poll=1' : ''}`, undefined, { signal }, guard);
  }

  async liveOwnerCreate(id: string, body: unknown, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<unknown> {
    return this.request('POST', `live/${encodeURIComponent(id)}`, body, { signal }, guard);
  }

  async liveOwnerContinue(id: string, body: unknown, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<unknown> {
    return this.request('POST', `live/${encodeURIComponent(id)}/continue`, body, { signal }, guard);
  }

  async liveOwnerPut(id: string, body: unknown, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<unknown> {
    return this.request('PUT', `live/${encodeURIComponent(id)}`, body, { signal }, guard);
  }

  async liveOwnerRevoke(id: string, body: unknown, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<unknown> {
    return this.request('POST', `live/${encodeURIComponent(id)}/revoke`, body, { signal }, guard);
  }

  async liveOwnerReissue(id: string, body: unknown, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<unknown> {
    return this.request('POST', `live/${encodeURIComponent(id)}/reissue`, body, { signal }, guard);
  }

  /** Deletes revision `revision`, only from the account whose master key is `keyId`. */
  async delete(id: string, revision: number, keyId: string): Promise<void> {
    await this.request('DELETE', `account/docs/${encodeURIComponent(id)}?revision=${revision}&key=${encodeURIComponent(keyId)}`);
  }
}
