import { describe, expect, it } from 'vitest';
import { bearerToken, jwksSource, parseAuthConfig, verifySessionToken, type AuthConfig, type Jwk, type KeySource } from './auth';

const ISSUER = 'https://clerk.example.test';
const NOW = Date.UTC(2026, 11, 3, 12);
const config: AuthConfig = { issuer: ISSUER, authorizedParties: ['https://typebridge.net'], allowedUsers: ['user_owner'] };

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const json = (value: unknown) => b64url(new TextEncoder().encode(JSON.stringify(value)));

async function keyPair(kid: string) {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as Jwk;
  return { privateKey: pair.privateKey, jwk: { kty: 'RSA', n: jwk.n, e: jwk.e, kid, alg: 'RS256', use: 'sig' } as Jwk };
}

async function sign(privateKey: CryptoKey, claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', kid: 'k1', typ: 'JWT' }) {
  const head = `${json(header)}.${json(claims)}`;
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(head)));
  return `${head}.${b64url(signature)}`;
}

const seconds = Math.floor(NOW / 1000);
const good = { iss: ISSUER, sub: 'user_owner', azp: 'https://typebridge.net', iat: seconds - 10, nbf: seconds - 10, exp: seconds + 60, sid: 'sess_1' };
const fixed = (keys: Jwk[]): KeySource => ({ keys: async () => keys });

describe('session tokens (#435)', () => {
  it('accepts a valid RS256 token from an invited user', async () => {
    const { privateKey, jwk } = await keyPair('k1');
    expect(await verifySessionToken(await sign(privateKey, good), config, fixed([jwk]), NOW)).toEqual({ ok: true, userId: 'user_owner' });
  });

  it('refuses bad signatures, other issuers, parties and algorithms', async () => {
    const { privateKey, jwk } = await keyPair('k1');
    const other = await keyPair('k1');
    const source = fixed([jwk]);
    const check = async (token: string) => (await verifySessionToken(token, config, source, NOW)).ok === false ? (await verifySessionToken(token, config, source, NOW) as { reason: string }).reason : 'ok';
    expect(await check(await sign(other.privateKey, good))).toBe('invalid');
    expect(await check(await sign(privateKey, { ...good, iss: 'https://evil.test' }))).toBe('invalid');
    expect(await check(await sign(privateKey, { ...good, azp: 'https://evil.test' }))).toBe('invalid');
    expect(await check(await sign(privateKey, { ...good, sub: '' }))).toBe('invalid');
    expect(await check(await sign(privateKey, good, { alg: 'HS256', kid: 'k1' }))).toBe('invalid');
    expect(await check(`${json({ alg: 'none', kid: 'k1' })}.${json(good)}.`)).toBe('invalid');
    const token = await sign(privateKey, good);
    const [h, , s] = token.split('.');
    expect(await check(`${h}.${json({ ...good, sub: 'user_other' })}.${s}`)).toBe('invalid');
    expect(await check('not-a-token')).toBe('invalid');
  });

  it('accepts only this app\'s session tokens: azp and sid are required (#448)', async () => {
    const { privateKey, jwk } = await keyPair('k1');
    const source = fixed([jwk]);
    const without = (claim: 'azp' | 'sid') => {
      const claims: Record<string, unknown> = { ...good };
      delete claims[claim];
      return claims;
    };
    // A token from another template of the same Clerk instance has no session id.
    expect(await verifySessionToken(await sign(privateKey, without('sid')), config, source, NOW)).toEqual({ ok: false, reason: 'invalid' });
    expect(await verifySessionToken(await sign(privateKey, without('azp')), config, source, NOW)).toEqual({ ok: false, reason: 'invalid' });
    for (const bad of [{ sid: '' }, { sid: 7 }, { azp: 7 }, { azp: '' }]) {
      expect(await verifySessionToken(await sign(privateKey, { ...good, ...bad }), config, source, NOW)).toEqual({ ok: false, reason: 'invalid' });
    }
    expect((await verifySessionToken(await sign(privateKey, good), config, source, NOW)).ok).toBe(true);
  });

  it('checks time claims with a small skew', async () => {
    const { privateKey, jwk } = await keyPair('k1');
    const source = fixed([jwk]);
    expect(await verifySessionToken(await sign(privateKey, { ...good, exp: seconds - 6 }), config, source, NOW)).toEqual({ ok: false, reason: 'expired' });
    expect((await verifySessionToken(await sign(privateKey, { ...good, exp: seconds - 3 }), config, source, NOW)).ok).toBe(true);
    expect(await verifySessionToken(await sign(privateKey, { ...good, nbf: seconds + 30 }), config, source, NOW)).toEqual({ ok: false, reason: 'invalid' });
    const noExp: Record<string, unknown> = { ...good };
    delete noExp.exp;
    expect(await verifySessionToken(await sign(privateKey, noExp), config, source, NOW)).toEqual({ ok: false, reason: 'expired' });
  });

  it('is invite-only and off until configured', async () => {
    const { privateKey, jwk } = await keyPair('k1');
    const token = await sign(privateKey, { ...good, sub: 'user_stranger' });
    expect(await verifySessionToken(token, config, fixed([jwk]), NOW)).toEqual({ ok: false, reason: 'not-invited' });
    expect(await verifySessionToken(token, { ...config, issuer: '' }, fixed([jwk]), NOW)).toEqual({ ok: false, reason: 'disabled' });
    expect(await verifySessionToken(undefined, config, fixed([jwk]), NOW)).toEqual({ ok: false, reason: 'missing' });
  });

  it('caches the JWKS and refetches once for an unknown key id', async () => {
    const first = await keyPair('k1');
    const second = await keyPair('k2');
    let published = [first.jwk];
    let clock = NOW;
    const fetched: string[] = [];
    const fetchImpl = (async (url: string) => { fetched.push(url); return new Response(JSON.stringify({ keys: published })); }) as unknown as typeof fetch;
    const source = jwksSource(`${ISSUER}/`, fetchImpl, () => clock);
    expect((await verifySessionToken(await sign(first.privateKey, good), config, source, NOW)).ok).toBe(true);
    expect((await verifySessionToken(await sign(first.privateKey, good), config, source, NOW)).ok).toBe(true);
    expect(fetched).toEqual([`${ISSUER}/.well-known/jwks.json`]);
    // The issuer rotates keys: the unknown kid triggers one refresh.
    published = [first.jwk, second.jwk];
    expect((await verifySessionToken(await sign(second.privateKey, good, { alg: 'RS256', kid: 'k2' }), config, source, NOW)).ok).toBe(true);
    expect(fetched).toHaveLength(2);
    // Bogus kids within a minute do not hammer the issuer.
    await verifySessionToken(await sign(second.privateKey, good, { alg: 'RS256', kid: 'k9' }), config, source, NOW);
    expect(fetched).toHaveLength(2);
    clock += 3_600_001;
    await source.keys(false);
    expect(fetched).toHaveLength(3);
  });

  it('shares one JWKS fetch between concurrent requests and backs off after a failure', async () => {
    let clock = NOW;
    let calls = 0;
    let fail = true;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { jwk } = await keyPair('k1');
    const fetchImpl = (async () => {
      calls += 1;
      await gate;
      return fail ? new Response('down', { status: 503 }) : new Response(JSON.stringify({ keys: [jwk] }));
    }) as unknown as typeof fetch;
    const source = jwksSource(ISSUER, fetchImpl, () => clock);
    const burst = Array.from({ length: 20 }, () => source.keys(false).catch(() => 'failed'));
    release();
    expect(await Promise.all(burst)).toEqual(Array(20).fill('failed'));
    expect(calls).toBe(1);
    // While the issuer is down, requests fail without asking it again.
    await expect(source.keys(false)).rejects.toThrow();
    expect(calls).toBe(1);
    clock += 10_001;
    fail = false;
    expect(await source.keys(false)).toEqual([jwk]);
    expect(calls).toBe(2);
  });

  it('lets concurrent requests with a rotated key wait for the same refresh', async () => {
    const first = await keyPair('k1');
    const second = await keyPair('k2');
    let published = [first.jwk];
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      await Promise.resolve();
      return new Response(JSON.stringify({ keys: published }));
    }) as unknown as typeof fetch;
    const source = jwksSource(ISSUER, fetchImpl, () => NOW);
    await source.keys(false);
    published = [first.jwk, second.jwk];
    const token = await sign(second.privateKey, good, { alg: 'RS256', kid: 'k2' });
    const results = await Promise.all([verifySessionToken(token, config, source, NOW), verifySessionToken(token, config, source, NOW)]);
    expect(results.map((result) => result.ok)).toEqual([true, true]);
    expect(calls).toBe(2);
  });

  it('reads bearer tokens and configuration', () => {
    expect(bearerToken(new Request('https://x.test', { headers: { Authorization: 'Bearer a.b.c' } }))).toBe('a.b.c');
    expect(bearerToken(new Request('https://x.test', { headers: { Authorization: 'Bearer owner-key' } }))).toBeUndefined();
    expect(parseAuthConfig({ AUTH_ISSUER: `${ISSUER}/`, ALLOWED_ORIGIN: 'https://typebridge.net', AUTH_ALLOWED_USERS: 'user_a, user_b' })).toEqual({
      issuer: ISSUER, authorizedParties: ['https://typebridge.net'], allowedUsers: ['user_a', 'user_b'],
    });
    expect(parseAuthConfig({}).issuer).toBe('');
    // Without any origin setting, tokens from the API's default origin are accepted.
    expect(parseAuthConfig({}).authorizedParties).toEqual(['https://typebridge.net']);
  });
});

describe('GET /api/v1/me (#435)', () => {
  it('answers who is signed in, and 404 until sign-in is configured', async () => {
    const { handle, parseConfig } = await import('./api');
    const { MemoryStore } = await import('./store');
    const { privateKey, jwk } = await keyPair('k1');
    const base = { store: new MemoryStore(), config: parseConfig({}), now: () => NOW, randomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)) };
    const deps = { ...base, auth: { config, keys: fixed([jwk]) } };
    const get = (d: typeof base, token?: string) =>
      handle(new Request('https://api.typebridge.net/api/v1/me', { headers: { Origin: 'https://typebridge.net', ...(token ? { Authorization: `Bearer ${token}` } : {}) } }), d);
    const ok = await get(deps, await sign(privateKey, good));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ userId: 'user_owner', plan: 'free', shortLinkExpiries: [1, 3, 7] });
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe('https://typebridge.net');
    expect((await get(deps)).status).toBe(401);
    expect(await (await get(deps, await sign(privateKey, { ...good, exp: seconds - 60 }))).json()).toEqual({ error: 'token_expired' });
    expect((await get(deps, await sign(privateKey, { ...good, sub: 'user_stranger' }))).status).toBe(403);
    expect((await get(base, await sign(privateKey, good))).status).toBe(404);
    const broken = { ...base, auth: { config, keys: { keys: async () => { throw new Error('JWKS 500'); } } } };
    expect((await get(broken, await sign(privateKey, good))).status).toBe(503);
  });
});
