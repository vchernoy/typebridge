/**
 * Sign-in for the optional account API (#435, slice 2): verifies a session token (a JWT signed
 * with RS256, as Clerk issues them) against the issuer's published keys. The token proves who
 * the user is; it never unlocks anything, because account documents are end-to-end encrypted.
 *
 * Nothing here logs tokens or claims.
 */

export interface AuthConfig {
  /** The token issuer, e.g. https://clerk.typebridge.net. Empty disables sign-in. */
  issuer: string;
  /** Allowed `azp` (authorized party) values: the app origins that may present tokens. */
  authorizedParties: string[];
  /** Invite-only: user ids (`sub`) allowed in. Empty means nobody is allowed yet. */
  allowedUsers: string[];
}

export interface Jwk {
  kid?: string;
  kty: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

/** Where verification keys come from; `refresh` asks for a fresh copy (unknown `kid`). */
export interface KeySource {
  keys(refresh: boolean): Promise<Jwk[]>;
}

export type AuthResult = { ok: true; userId: string } | { ok: false; reason: 'missing' | 'invalid' | 'expired' | 'not-invited' | 'disabled' };

/** Clock skew tolerated on `exp`, `nbf` and `iat`. */
const SKEW_SECONDS = 5;

function decodeSegment(segment: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw new Error('bad segment');
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '=='.slice(0, (4 - (segment.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

function decodeJson(segment: string): Record<string, unknown> {
  const value: unknown = JSON.parse(new TextDecoder().decode(decodeSegment(segment)));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('bad json');
  return value as Record<string, unknown>;
}

/** The bearer token from `Authorization`, or undefined. */
export function bearerToken(request: Request): string | undefined {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(header);
  return match?.[1];
}

async function importKey(jwk: Jwk): Promise<CryptoKey | undefined> {
  if (jwk.kty !== 'RSA' || (jwk.alg && jwk.alg !== 'RS256') || (jwk.use && jwk.use !== 'sig') || !jwk.n || !jwk.e) return undefined;
  try {
    return await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  } catch {
    return undefined;
  }
}

export async function verifySessionToken(token: string | undefined, config: AuthConfig, source: KeySource, nowMs: number): Promise<AuthResult> {
  if (!config.issuer) return { ok: false, reason: 'disabled' };
  if (!token) return { ok: false, reason: 'missing' };
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'invalid' };
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    header = decodeJson(parts[0]);
    claims = decodeJson(parts[1]);
    signature = decodeSegment(parts[2]);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  // Only RS256: never `none`, never an HMAC that could be keyed with the public key.
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return { ok: false, reason: 'invalid' };

  let jwk = (await source.keys(false)).find((key) => key.kid === header.kid);
  if (!jwk) jwk = (await source.keys(true)).find((key) => key.kid === header.kid);
  const key = jwk && (await importKey(jwk));
  if (!key) return { ok: false, reason: 'invalid' };
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, signed))) return { ok: false, reason: 'invalid' };

  const now = Math.floor(nowMs / 1000);
  if (claims.iss !== config.issuer) return { ok: false, reason: 'invalid' };
  if (typeof claims.sub !== 'string' || !claims.sub) return { ok: false, reason: 'invalid' };
  if (typeof claims.exp !== 'number' || claims.exp + SKEW_SECONDS < now) return { ok: false, reason: 'expired' };
  if (typeof claims.nbf === 'number' && claims.nbf - SKEW_SECONDS > now) return { ok: false, reason: 'invalid' };
  if (typeof claims.iat === 'number' && claims.iat - SKEW_SECONDS > now) return { ok: false, reason: 'invalid' };
  // Only a session token for this app (#448): Clerk puts the session in `sid`, which tokens from
  // its other templates for the same instance lack, and the requesting origin in `azp`.
  if (typeof claims.azp !== 'string' || !config.authorizedParties.includes(claims.azp)) return { ok: false, reason: 'invalid' };
  if (typeof claims.sid !== 'string' || !claims.sid) return { ok: false, reason: 'invalid' };
  if (!config.allowedUsers.includes(claims.sub)) return { ok: false, reason: 'not-invited' };
  return { ok: true, userId: claims.sub };
}

/**
 * The issuer's JWKS (`<issuer>/.well-known/jwks.json`), cached for an hour. Concurrent loads share
 * one fetch, a refresh for an unknown `kid` is allowed at most once a minute, and after a failed
 * load the issuer is not asked again for ten seconds, so bad tokens or an issuer outage cannot turn
 * a burst of requests into a burst of fetches.
 */
export function jwksSource(issuer: string, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): KeySource {
  let cached: { keys: Jwk[]; at: number } | undefined;
  let inFlight: Promise<Jwk[]> | undefined;
  let lastRefresh = -Infinity;
  let failedAt = -Infinity;
  function load(): Promise<Jwk[]> {
    if (inFlight) return inFlight;
    if (now() - failedAt < 10_000) return cached ? Promise.resolve(cached.keys) : Promise.reject(new Error('JWKS unavailable'));
    inFlight = (async () => {
      try {
        const response = await fetchImpl(`${issuer.replace(/\/$/, '')}/.well-known/jwks.json`);
        if (!response.ok) throw new Error(`JWKS ${response.status}`);
        const body = (await response.json()) as { keys?: Jwk[] };
        cached = { keys: Array.isArray(body.keys) ? body.keys : [], at: now() };
        return cached.keys;
      } catch (error) {
        failedAt = now();
        throw error;
      } finally {
        inFlight = undefined;
      }
    })();
    return inFlight;
  }
  return {
    async keys(refresh) {
      if (refresh) {
        // A refresh already under way (say, for a rotated key) is the answer for this kid too.
        if (inFlight) return inFlight;
        if (now() - lastRefresh < 60_000) return cached?.keys ?? [];
        lastRefresh = now();
        return load();
      }
      if (cached && now() - cached.at < 3_600_000) return cached.keys;
      return load();
    },
  };
}

export function parseAuthConfig(env: Record<string, unknown>): AuthConfig {
  const list = (value: unknown) => (typeof value === 'string' ? value.split(',').map((item) => item.trim()).filter(Boolean) : []);
  return {
    issuer: typeof env.AUTH_ISSUER === 'string' ? env.AUTH_ISSUER.trim().replace(/\/$/, '') : '',
    // Same default origin as the API's own CORS check (parseConfig in api.ts).
    authorizedParties: list(env.AUTH_AUTHORIZED_PARTIES ?? env.ALLOWED_ORIGIN ?? 'https://typebridge.net'),
    allowedUsers: list(env.AUTH_ALLOWED_USERS),
  };
}
