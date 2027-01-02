/** Cloudflare Worker entry for the short-link API (#425). See docs/SHORT-LINKS-DEPLOY.md. */

import { handle, parseConfig, type Limiter } from './api';
import { jwksSource, parseAuthConfig, type KeySource } from './auth';
import { parseAccountConfig } from './account-api';
import { AccountStore } from './account-store';
import { CloudflareStore, type D1Like, type R2Like } from './store';
import { LiveShareStore } from './live-share-store';

interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  DB: D1Like;
  BLOBS: R2Like;
  UPLOAD_LIMITER?: RateLimitBinding;
  READ_LIMITER?: RateLimitBinding;
  /** Disabled local/proposed lightweight guest head lane: intended 240 per
   * 60 seconds. Not present in deployed wrangler.toml; fallback is 120 reads. */
  LIVE_HEAD_LIMITER?: RateLimitBinding;
  /** Account requests per signed-in user (#448); without it they are not limited. */
  ACCOUNT_LIMITER?: RateLimitBinding;
  ALLOWED_ORIGIN?: string;
  /** Local #692 testing only. Intentionally absent from production configuration. */
  LIVE_SHARE_ENABLED?: string;
  /** Independent controlled-restore marker, intentionally absent from deployed config. */
  LIVE_SHARE_INCARNATION?: string;
  /** Local-only scheduled cleanup opt-in, absent from deployed config. */
  LIVE_SHARE_CLEANUP_ENABLED?: string;
  FREE_EXPIRY_DAYS?: string;
  DEFAULT_EXPIRY_DAYS?: string;
  MAX_BLOB_BYTES?: string;
  /** Links, and bytes in them, that may be made without an account in one UTC day. */
  ANONYMOUS_LINKS_PER_DAY?: string;
  ANONYMOUS_BYTES_PER_DAY?: string;
  /** Secret: lowercase hex SHA-256 of the owner key. */
  OWNER_KEY_SHA256?: string;
  /** Optional sign-in (#435): the session-token issuer, e.g. the Clerk frontend API URL. */
  AUTH_ISSUER?: string;
  /** Comma-separated user ids allowed in while sign-in is invite-only. */
  AUTH_ALLOWED_USERS?: string;
  /** Comma-separated allowed `azp` values; defaults to ALLOWED_ORIGIN. */
  AUTH_AUTHORIZED_PARTIES?: string;
}

// Kept across requests in one isolate, so the JWKS is fetched about once an hour.
let keySource: { issuer: string; source: KeySource } | undefined;
function keysFor(issuer: string): KeySource {
  if (keySource?.issuer !== issuer) keySource = { issuer, source: jwksSource(issuer) };
  return keySource.source;
}

/** R2 deletes up to 1,000 keys per call. */
export const CLEANUP_BATCH = 500;
/** An upload still unfinished after this long was abandoned. */
const ABANDONED_AFTER_MS = 3_600_000;
/**
 * A Free-plan Worker invocation may make 50 D1 queries. Short-link cleanup takes 3 per round and
 * account cleanup 2, so 10 + 5 rounds stay within 40; one round of unfinished preview images adds 2.
 */
export const CLEANUP_ROUNDS = 10;
export const ACCOUNT_CLEANUP_ROUNDS = 5;
/** Live sweep costs at most 2 D1 statements each; 42 existing + 8 = 50. */
export const LIVE_CLEANUP_ROUNDS = 4;
export const LIVE_CLEANUP_BATCH = 100;

const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));

function limiter(env: Env): Limiter {
  return {
    async allow(kind, key) {
      const binding = { upload: env.UPLOAD_LIMITER, read: env.READ_LIMITER, account: env.ACCOUNT_LIMITER, 'live-head': env.LIVE_HEAD_LIMITER ?? env.READ_LIMITER }[kind];
      return binding ? (await binding.limit({ key })).success : true;
    },
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const config = parseConfig(env as unknown as Record<string, unknown>);
    const authConfig = parseAuthConfig(env as unknown as Record<string, unknown>);
    const auth = authConfig.issuer ? { config: authConfig, keys: keysFor(authConfig.issuer) } : undefined;
    const account = auth
      ? { store: new AccountStore(env.DB, env.BLOBS, () => Array.from(randomBytes(8), (b) => b.toString(16).padStart(2, '0')).join('')), config: parseAccountConfig(env as unknown as Record<string, unknown>) }
      : undefined;
    const liveShare = env.LIVE_SHARE_ENABLED === '1' && account
      ? new LiveShareStore(env.DB, env.BLOBS, () => crypto.randomUUID(), env.LIVE_SHARE_INCARNATION ?? '')
      : undefined;
    return handle(request, { store: new CloudflareStore(env.DB, env.BLOBS), config, now: Date.now, randomBytes, limiter: limiter(env), auth, account, liveShare });
  },

  /**
   * Cron (hourly): removes expired blobs. Each round costs 3 D1 queries, and 10 rounds of 500
   * stay well inside the 50-query limit per invocation; anything left waits for the next hour.
   * Reads already refuse a blob the moment it expires.
   */
  async scheduled(_event: unknown, env: Env): Promise<void> {
    const store = new CloudflareStore(env.DB, env.BLOBS);
    for (let round = 0; round < CLEANUP_ROUNDS; round++) {
      if ((await store.deleteExpired(Date.now(), CLEANUP_BATCH)) < CLEANUP_BATCH) break;
    }
    // Preview images whose upload never finished (#514).
    await store.sweepPreviewImages(Date.now(), ABANDONED_AFTER_MS, CLEANUP_BATCH);
    // Account objects whose delete failed, or uploads abandoned for over an hour (#435).
    const accounts = new AccountStore(env.DB, env.BLOBS, () => '');
    for (let round = 0; round < ACCOUNT_CLEANUP_ROUNDS; round++) {
      if ((await accounts.sweep(Date.now(), ABANDONED_AFTER_MS, CLEANUP_BATCH)) < CLEANUP_BATCH) break;
    }
    if (env.LIVE_SHARE_CLEANUP_ENABLED === '1') {
      const live = new LiveShareStore(env.DB, env.BLOBS, () => crypto.randomUUID(), env.LIVE_SHARE_INCARNATION ?? '');
      // Do not scan R2 or discard unresolved writer fences. Each round is
      // independently bounded and restartable, even with the fetch API off.
      // The flag is never set in deployed config.
      for (let round = 0; round < LIVE_CLEANUP_ROUNDS; round++) {
        // A failed delete reserves a retry delay, so the following bounded
        // round may make progress on other eligible claims.
        await live.sweep(Date.now(), ABANDONED_AFTER_MS, LIVE_CLEANUP_BATCH);
      }
    }
  },
};
