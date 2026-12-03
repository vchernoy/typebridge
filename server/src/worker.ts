/** Cloudflare Worker entry for the short-link API (#425). See docs/SHORT-LINKS-DEPLOY.md. */

import { handle, parseConfig, type Limiter } from './api';
import { CloudflareStore, type D1Like, type R2Like } from './store';

interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  DB: D1Like;
  BLOBS: R2Like;
  UPLOAD_LIMITER?: RateLimitBinding;
  READ_LIMITER?: RateLimitBinding;
  ALLOWED_ORIGIN?: string;
  FREE_EXPIRY_DAYS?: string;
  DEFAULT_EXPIRY_DAYS?: string;
  MAX_BLOB_BYTES?: string;
  /** Secret: lowercase hex SHA-256 of the owner key. */
  OWNER_KEY_SHA256?: string;
}

const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));

function limiter(env: Env): Limiter {
  return {
    async allow(kind, key) {
      const binding = kind === 'upload' ? env.UPLOAD_LIMITER : env.READ_LIMITER;
      return binding ? (await binding.limit({ key })).success : true;
    },
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const config = parseConfig(env as unknown as Record<string, unknown>);
    return handle(request, { store: new CloudflareStore(env.DB, env.BLOBS), config, now: Date.now, randomBytes, limiter: limiter(env) });
  },

  /** Cron: removes expired blobs in batches. Reads already refuse them as soon as they expire. */
  async scheduled(_event: unknown, env: Env): Promise<void> {
    const store = new CloudflareStore(env.DB, env.BLOBS);
    for (let round = 0; round < 20; round++) {
      if ((await store.deleteExpired(Date.now(), 500)) < 500) break;
    }
  },
};
