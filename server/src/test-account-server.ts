/**
 * An in-process account API for tests (#435): the real Worker handler on SQLite and in-memory R2,
 * with session tokens signed by a test issuer. Server tests call it directly; browser-side tests
 * use its `fetch` so the client is checked against the real routes, not a mock.
 */
import { handle, parseConfig, type Deps, type Limiter } from './api';
import { parseAccountConfig } from './account-api';
import { AccountStore } from './account-store';
import type { AuthConfig, KeySource } from './auth';
import { MemoryStore } from './store';
import { MemoryR2, SqliteD1 } from './test-helpers';

export const TEST_ISSUER = 'https://clerk.example.test';
export const TEST_ORIGIN = 'https://typebridge.net';
export const TEST_API = 'https://api.typebridge.net/api/v1';
export const TEST_LIVE_INCARNATION = 'a'.repeat(32);

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const json = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));

const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
/** The test issuer's published keys. */
export const TEST_JWKS = { keys: [{ kty: 'RSA', n: publicJwk.n, e: publicJwk.e, kid: 'k1', alg: 'RS256' }] };
const keys: KeySource = { keys: async () => TEST_JWKS.keys };

/** A session token for `sub`, valid for `seconds` (a minute) after `now`, presented by `origin`. */
export async function testToken(sub: string, now: number, options: { seconds?: number; origin?: string } = {}): Promise<string> {
  const s = Math.floor(now / 1000);
  const head = `${json({ alg: 'RS256', kid: 'k1' })}.${json({ iss: TEST_ISSUER, sub, exp: s + (options.seconds ?? 60), azp: options.origin ?? TEST_ORIGIN, sid: `sess_${sub}` })}`;
  return `${head}.${b64url(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(head))))}`;
}

/** `origin` is the app's origin (TEST_ORIGIN); browser tests pass the page's. */
export function accountTestServer(options: { now: number | (() => number); users?: string[]; env?: Record<string, string>; origin?: string; limiter?: Limiter }) {
  const origin = options.origin ?? TEST_ORIGIN;
  const now = typeof options.now === 'number' ? () => options.now as number : options.now;
  const auth: AuthConfig = { issuer: TEST_ISSUER, authorizedParties: [origin], allowedUsers: options.users ?? ['user_a', 'user_b', 'user_owner'] };
  const r2 = new MemoryR2();
  const d1 = new SqliteD1();
  d1.db.prepare('INSERT INTO live_share_incarnation(singleton,incarnation) VALUES (1,?)').run(TEST_LIVE_INCARNATION);
  let suffix = 0;
  const deps: Deps = {
    store: new MemoryStore(),
    config: parseConfig({ ALLOWED_ORIGIN: origin }),
    now,
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    limiter: options.limiter,
    auth: { config: auth, keys },
    account: { store: new AccountStore(d1, r2, () => String(++suffix)), config: parseAccountConfig(options.env ?? {}) },
  };
  /** Like fetch, against this server; requests carry the app's Origin as a browser would. */
  const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const headers = new Headers(request.headers);
    headers.set('Origin', origin);
    return handle(new Request(request, { headers }), deps);
  };
  /** Remembers the stored documents and returns a function that puts them back, as restoring a database backup would. */
  const backUp = () => {
    const tables = ['account_docs', 'account_tombstones'].map((name) => ({ name, rows: d1.db.prepare(`SELECT * FROM ${name}`).all() }));
    const objects = new Map(r2.objects);
    return () => {
      for (const { name, rows } of tables) {
        d1.db.exec(`DELETE FROM ${name}`);
        for (const row of rows) d1.db.prepare(`INSERT INTO ${name} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
      }
      for (const [key, value] of objects) r2.objects.set(key, value);
    };
  };
  return { deps, d1, r2, store: deps.account!.store, fetch: fetchImpl as typeof fetch, backUp };
}
