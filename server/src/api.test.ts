import { beforeEach, describe, expect, it } from 'vitest';
import { handle, makeId, parseConfig, sha256Hex, type Deps, type Limiter } from './api';
import worker, { type Env } from './worker';
import { CloudflareStore, MemoryStore, type D1Like, type Store } from './store';
import { MemoryR2, SqliteD1 } from './test-helpers';

const ORIGIN = 'https://typebridge.net';
const OWNER_KEY = 'owner-key-for-tests-only';
const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 3);

/** A version-1 blob: version byte, 12-byte IV, ciphertext and 16-byte tag (contents are opaque to the server). */
const blob = (size = 64) => {
  const bytes = new Uint8Array(size).fill(7);
  bytes[0] = 1;
  return bytes;
};

const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));

async function setup(store: Store, overrides: Partial<Deps> = {}) {
  let now = START;
  const config = parseConfig({ OWNER_KEY_SHA256: await sha256Hex(OWNER_KEY) });
  const deps: Deps = { store, config, now: () => now, randomBytes, ...overrides };
  const call = (method: string, path: string, init: { body?: Uint8Array; headers?: Record<string, string> } = {}) =>
    handle(new Request(`https://api.typebridge.net${path}`, { method, body: init.body?.slice(), headers: { Origin: ORIGIN, ...init.headers } }), deps);
  const create = async (query = '', headers: Record<string, string> = {}) => {
    const response = await call('POST', `/api/v1/s${query}`, { body: blob(), headers });
    return { response, body: (await response.json()) as { id: string; deleteToken: string; expiresAt: number | null; error?: string } };
  };
  return { deps, call, create, advance: (ms: number) => (now += ms) };
}

const owner = { Authorization: `Bearer ${OWNER_KEY}` };

for (const [name, makeStore] of [
  ['memory store', () => new MemoryStore()],
  ['D1 + R2 store', () => new CloudflareStore(new SqliteD1(), new MemoryR2())],
] as const) {
  describe(`short-link API (${name})`, () => {
    let store: Store;
    beforeEach(() => {
      store = makeStore();
    });

    it('stores a blob and returns it unchanged', async () => {
      const { call, create } = await setup(store);
      const { response, body } = await create();
      expect(response.status).toBe(201);
      expect(body.id).toMatch(/^[0-9A-Za-z]{10}$/);
      expect(body.deleteToken.length).toBeGreaterThanOrEqual(32);
      expect(body.expiresAt).toBe(START + 3 * DAY);
      const read = await call('GET', `/api/v1/s/${body.id}`);
      expect(read.status).toBe(200);
      expect(read.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
      expect(read.headers.get('Cache-Control')).toBe('no-store');
      expect(read.headers.get('X-Expires-At')).toBe(String(START + 3 * DAY));
      expect(read.headers.get('Access-Control-Expose-Headers')).toContain('X-Expires-At');
      expect(new Uint8Array(await read.arrayBuffer())).toEqual(blob());
    });

    it('lets everyone pick only the configured expiry choices', async () => {
      const { create } = await setup(store);
      expect((await create('?expires=1')).body.expiresAt).toBe(START + DAY);
      expect((await create('?expires=7')).body.expiresAt).toBe(START + 7 * DAY);
      for (const query of ['?expires=never', '?expires=30', '?expires=2']) {
        const { response, body } = await create(query);
        expect(response.status).toBe(400);
        expect(body.error).toBe('expiry_not_allowed');
      }
      expect((await create('?expires=-1')).body.error).toBe('bad_expiry');
    });

    it('lets the owner key choose never or any number of days', async () => {
      const { call, create, advance } = await setup(store);
      const never = await create('?expires=never', owner);
      expect(never.response.status).toBe(201);
      expect(never.body.expiresAt).toBeNull();
      expect((await create('?expires=365', owner)).body.expiresAt).toBe(START + 365 * DAY);
      advance(10_000 * DAY);
      expect((await call('GET', `/api/v1/s/${never.body.id}`)).status).toBe(200);
    });

    it('refuses a wrong owner key instead of silently treating it as anonymous', async () => {
      const { create } = await setup(store);
      const { response, body } = await create('?expires=never', { Authorization: 'Bearer wrong' });
      expect(response.status).toBe(401);
      expect(body.error).toBe('bad_owner_key');
    });

    it('stops serving a blob once it expires and the cleanup removes it', async () => {
      const { call, create, advance } = await setup(store);
      const { body } = await create('?expires=1');
      const kept = await create('?expires=never', owner);
      advance(DAY - 1);
      expect((await call('GET', `/api/v1/s/${body.id}`)).status).toBe(200);
      advance(1);
      const expired = await call('GET', `/api/v1/s/${body.id}`);
      expect(expired.status).toBe(410);
      expect(await expired.json()).toEqual({ error: 'expired' });
      expect(await store.deleteExpired(START + DAY, 100)).toBe(1);
      expect((await call('GET', `/api/v1/s/${body.id}`)).status).toBe(404);
      expect((await call('GET', `/api/v1/s/${kept.body.id}`)).status).toBe(200);
    });

    it('deletes only with the right delete token or the owner key', async () => {
      const { call, create } = await setup(store);
      const { body } = await create();
      expect((await call('DELETE', `/api/v1/s/${body.id}`)).status).toBe(403);
      expect((await call('DELETE', `/api/v1/s/${body.id}`, { headers: { 'X-Delete-Token': 'wrong' } })).status).toBe(403);
      expect((await call('DELETE', `/api/v1/s/${body.id}`, { headers: { 'X-Delete-Token': body.deleteToken } })).status).toBe(204);
      expect((await call('GET', `/api/v1/s/${body.id}`)).status).toBe(404);
      const second = await create();
      expect((await call('DELETE', `/api/v1/s/${second.body.id}`, { headers: owner })).status).toBe(204);
      expect((await call('DELETE', '/api/v1/s/AAAAAAAAAA', { headers: { 'X-Delete-Token': 'x' } })).status).toBe(403);
    });

    it('lets only the owner change the expiry of an existing blob', async () => {
      const { call, create, advance } = await setup(store);
      const { body } = await create('?expires=1');
      expect((await call('PATCH', `/api/v1/s/${body.id}?expires=never`)).status).toBe(403);
      expect((await call('PATCH', `/api/v1/s/${body.id}?expires=never`, { headers: { 'X-Delete-Token': body.deleteToken } })).status).toBe(403);
      const patched = await call('PATCH', `/api/v1/s/${body.id}?expires=never`, { headers: owner });
      expect(patched.status).toBe(200);
      expect(await patched.json()).toEqual({ expiresAt: null });
      advance(30 * DAY);
      expect((await call('GET', `/api/v1/s/${body.id}`)).status).toBe(200);
      expect((await call('PATCH', '/api/v1/s/AAAAAAAAAA?expires=never', { headers: owner })).status).toBe(404);
    });

    it('retries a taken id and gives up instead of overwriting', async () => {
      const fixed = (length: number) => new Uint8Array(length).fill(5);
      const { call, create } = await setup(store, { randomBytes: fixed });
      const first = await create();
      expect(first.response.status).toBe(201);
      expect((await create()).response.status).toBe(503);
      const kept = await call('GET', `/api/v1/s/${first.body.id}`);
      expect(new Uint8Array(await kept.arrayBuffer())).toEqual(blob());
    });

    it('reports a blob removed by cleanup instead of extending nothing', async () => {
      const { call, create, advance } = await setup(store);
      const { body } = await create('?expires=1');
      advance(2 * DAY);
      const original = store.getMeta.bind(store);
      store.getMeta = async (id) => {
        const meta = await original(id);
        await store.deleteExpired(START + 2 * DAY, 100);
        return meta;
      };
      expect((await call('PATCH', `/api/v1/s/${body.id}?expires=never`, { headers: owner })).status).toBe(404);
    });

    it('enforces the size cap and the blob format', async () => {
      const { call, deps } = await setup(store);
      const max = deps.config.maxBlobBytes;
      expect(max).toBe(36_029);
      expect((await call('POST', '/api/v1/s', { body: blob(max) })).status).toBe(201);
      expect((await call('POST', '/api/v1/s', { body: blob(max + 1) })).status).toBe(413);
      expect((await call('POST', '/api/v1/s', { body: blob(29) })).status).toBe(400);
      const wrongVersion = blob();
      wrongVersion[0] = 2;
      expect((await call('POST', '/api/v1/s', { body: wrongVersion })).status).toBe(400);
    });

    it('makes links without an account up to the number for one UTC day', async () => {
      const { deps, create, advance } = await setup(store);
      deps.config.anonymousPerDay = { links: 2, bytes: 1000 };
      expect((await create()).response.status).toBe(201);
      expect((await create()).response.status).toBe(201);
      advance(DAY - 1);
      const over = await create();
      expect(over.response.status).toBe(503);
      expect(over.body).toEqual({ error: 'daily_limit' });
      expect((await create('?expires=never', owner)).response.status).toBe(201);
      advance(1);
      expect((await create()).response.status).toBe(201);
    });

    it('makes links without an account up to the bytes for one UTC day', async () => {
      const { deps, call } = await setup(store);
      const upload = async (size: number) => (await call('POST', '/api/v1/s', { body: blob(size) })).status;
      deps.config.anonymousPerDay = { links: 10, bytes: 160 };
      expect(await upload(161)).toBe(503);
      expect(await upload(100)).toBe(201);
      expect(await upload(61)).toBe(503);
      expect(await upload(60)).toBe(201);
      deps.config.anonymousPerDay = { links: 0, bytes: 1000 };
      expect(await upload(60)).toBe(503);
    });

    it('does not pass the number for a day when uploads arrive together', async () => {
      const { deps, create } = await setup(store);
      deps.config.anonymousPerDay = { links: 3, bytes: 1000 };
      const made = await Promise.all(Array.from({ length: 8 }, () => create()));
      expect(made.filter(({ response }) => response.status === 201)).toHaveLength(3);
    });

    it('counts neither refused uploads nor links of the owner for the day', async () => {
      let allowed = false;
      const { deps, call, create } = await setup(store, { limiter: { allow: async () => allowed } });
      deps.config.anonymousPerDay = { links: 1, bytes: 1000 };
      expect((await create()).response.status).toBe(429);
      allowed = true;
      expect((await call('POST', '/api/v1/s', { body: blob(deps.config.maxBlobBytes + 1) })).status).toBe(413);
      expect((await call('POST', '/api/v1/s', { body: blob(29) })).status).toBe(400);
      expect((await create('?expires=never')).response.status).toBe(400);
      expect((await create('?previewTitle=Title')).response.status).toBe(403);
      expect((await create('', owner)).response.status).toBe(201);
      expect((await create()).response.status).toBe(201);
    });
  });
}

describe('short-link API rules', () => {
  it('refuses calls from other sites and answers preflight only for TypeBridge', async () => {
    const { deps } = await setup(new MemoryStore());
    const from = (origin: string, method = 'GET') =>
      handle(new Request('https://api.typebridge.net/api/v1/s/AAAAAAAAAA', { method, headers: { Origin: origin } }), deps);
    expect((await from('https://evil.example')).status).toBe(403);
    const preflight = await from(ORIGIN, 'OPTIONS');
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('X-Delete-Token');
  });

  it('applies rate limits to everyone but the owner', async () => {
    const calls: string[] = [];
    const limiter: Limiter = { allow: async (kind) => (calls.push(kind), false) };
    const { create, call } = await setup(new MemoryStore(), { limiter });
    expect((await create()).response.status).toBe(429);
    expect((await create('?expires=never', owner)).response.status).toBe(201);
    expect((await call('GET', '/api/v1/s/AAAAAAAAAA')).status).toBe(429);
    expect((await call('GET', '/api/v1/s/AAAAAAAAAA', { headers: owner })).status).toBe(404);
    expect(calls).toEqual(['upload', 'read']);
  });

  it('counts an IPv4 address by itself and IPv6 addresses by their /64', async () => {
    const keys: string[] = [];
    const limiter: Limiter = { allow: async (_kind, key) => (keys.push(key), true) };
    const { create } = await setup(new MemoryStore(), { limiter });
    const addresses = {
      '192.0.2.1': '192.0.2.1',
      '::ffff:192.0.2.1': '::ffff:192.0.2.1',
      '2001:db8:1:2:3:4:5:6': '2001:db8:1:2::/64',
      '2001:DB8:1:2::7': '2001:db8:1:2::/64',
      '2001:0db8:0001:0002:ffff::': '2001:db8:1:2::/64',
      '2001:db8:1:3::7': '2001:db8:1:3::/64',
      '2001:db8::7': '2001:db8:0:0::/64',
      '2001:db8:0:0:1::': '2001:db8:0:0::/64',
      '::1': '0:0:0:0::/64',
    };
    for (const address of Object.keys(addresses)) expect((await create('', { 'CF-Connecting-IP': address })).response.status).toBe(201);
    await create();
    expect(keys).toEqual([...Object.values(addresses), 'unknown']);
  });

  it('answers unknown paths, ids and methods without touching storage', async () => {
    const { call } = await setup(new MemoryStore());
    expect((await call('GET', '/api/v1/s/short')).status).toBe(404);
    expect((await call('GET', '/api/v1/s/AAAAAAAAAA')).status).toBe(404);
    expect((await call('PUT', '/api/v1/s/AAAAAAAAAA')).status).toBe(405);
    expect((await call('GET', '/api/v1/s')).status).toBe(405);
    expect((await call('GET', '/elsewhere')).status).toBe(404);
  });

  it('keeps a blob extended before cleanup claims it, and refuses extending one already claimed', async () => {
    const d1 = new SqliteD1();
    const r2 = new MemoryR2();
    const store = new CloudflareStore(d1, r2);
    const { call, create, advance } = await setup(store);
    const extended = await create('?expires=1');
    const claimed = await create('?expires=1');
    advance(2 * DAY);
    expect((await call('PATCH', `/api/v1/s/${extended.body.id}?expires=never`, { headers: owner })).status).toBe(200);
    // Once cleanup has claimed a blob, an extension can no longer race its deletion.
    d1.afterAll = async () => {
      d1.afterAll = undefined;
      expect((await call('PATCH', `/api/v1/s/${claimed.body.id}?expires=never`, { headers: owner })).status).toBe(404);
    };
    expect(await store.deleteExpired(START + 2 * DAY, 100)).toBe(1);
    expect((await call('GET', `/api/v1/s/${extended.body.id}`)).status).toBe(200);
    expect((await call('GET', `/api/v1/s/${claimed.body.id}`)).status).toBe(404);
    expect(r2.objects.size).toBe(1);
  });

  it('cleans up within the D1 query limit per invocation and drains large backlogs over runs', async () => {
    const d1 = new SqliteD1();
    let queries = 0;
    const counted: D1Like = { prepare: (sql) => { queries++; return d1.prepare(sql); } };
    const r2 = new MemoryR2();
    const store = new CloudflareStore(counted, r2);
    const past = Date.now() - DAY;
    for (let i = 0; i < 5_200; i++) {
      const id = `E${String(i).padStart(9, '0')}`;
      await store.insert({ id, ownerId: null, createdAt: past - DAY, expiresAt: past, size: 31, deleteTokenHash: 'x' }, blob(31));
    }
    await store.insert({ id: 'KEEP000000', ownerId: 'owner', createdAt: past, expiresAt: null, size: 31, deleteTokenHash: 'x' }, blob(31));
    queries = 0;
    await worker.scheduled(undefined, { DB: counted, BLOBS: r2 } as Env);
    expect(queries).toBeLessThanOrEqual(50);
    expect(r2.objects.size).toBe(201);
    queries = 0;
    await worker.scheduled(undefined, { DB: counted, BLOBS: r2 } as Env);
    expect(queries).toBeLessThanOrEqual(50);
    expect([...r2.objects.keys()]).toEqual(['s/KEEP000000']);
  });

  it('keeps an upload that fails in storage counted for the day', async () => {
    const r2 = new MemoryR2();
    const { deps, create } = await setup(new CloudflareStore(new SqliteD1(), r2));
    deps.config.anonymousPerDay = { links: 1, bytes: 1000 };
    r2.put = async () => { throw new Error('R2 unavailable'); };
    await expect(create()).rejects.toThrow('R2 unavailable');
    expect((await create()).response.status).toBe(503);
  });

  it('retries the R2 delete of an expired blob until it succeeds, and hides it meanwhile', async () => {
    const r2 = new MemoryR2();
    const store = new CloudflareStore(new SqliteD1(), r2);
    const { call, create, advance } = await setup(store);
    const { body } = await create('?expires=1');
    advance(2 * DAY);
    const realDelete = r2.delete.bind(r2);
    r2.delete = async () => { throw new Error('R2 unavailable'); };
    expect(await store.deleteExpired(START + 2 * DAY, 100)).toBe(0);
    expect(r2.objects.size).toBe(1);
    expect((await call('GET', `/api/v1/s/${body.id}`)).status).toBe(404);
    // A claimed blob cannot be revived by the owner while its deletion is pending.
    expect((await call('PATCH', `/api/v1/s/${body.id}?expires=never`, { headers: owner })).status).toBe(404);
    r2.delete = realDelete;
    expect(await store.deleteExpired(START + 2 * DAY, 100)).toBe(1);
    expect(r2.objects.size).toBe(0);
  });

  it('stops reading an upload without Content-Length once it passes the cap', async () => {
    const { deps } = await setup(new MemoryStore());
    let pulled = 0;
    const chunk = blob(4096);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(chunk);
        if (pulled > 1000) controller.close();
      },
    });
    const request = new Request('https://api.typebridge.net/api/v1/s', { method: 'POST', body, headers: { Origin: ORIGIN }, duplex: 'half' } as RequestInit);
    expect(request.headers.get('Content-Length')).toBeNull();
    expect((await handle(request, deps)).status).toBe(413);
    expect(pulled).toBeLessThan(20);
  });

  it('makes base62 ids of ten characters', () => {
    const ids = new Set(Array.from({ length: 200 }, () => makeId(randomBytes)));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^[0-9A-Za-z]{10}$/);
  });

  it('validates the configuration', () => {
    expect(parseConfig({}).freeExpiryDays).toEqual([1, 3, 7]);
    expect(parseConfig({ FREE_EXPIRY_DAYS: '3, 90', DEFAULT_EXPIRY_DAYS: '90' }).defaultExpiryDays).toBe(90);
    expect(() => parseConfig({ DEFAULT_EXPIRY_DAYS: '5' })).toThrow();
    expect(() => parseConfig({ OWNER_KEY_SHA256: 'not-hex' })).toThrow();
    expect(parseConfig({}).ownerKeyHash).toBe('');
    expect(parseConfig({}).anonymousPerDay).toEqual({ links: 1000, bytes: 209_715_200 });
    expect(parseConfig({ ANONYMOUS_LINKS_PER_DAY: '0', ANONYMOUS_BYTES_PER_DAY: '5000' }).anonymousPerDay).toEqual({ links: 0, bytes: 5000 });
    expect(parseConfig({ ANONYMOUS_LINKS_PER_DAY: '' }).anonymousPerDay.links).toBe(1000);
    expect(parseConfig({ ANONYMOUS_LINKS_PER_DAY: 0, ANONYMOUS_BYTES_PER_DAY: 5000 }).anonymousPerDay).toEqual({ links: 0, bytes: 5000 });
    for (const value of ['-1', '1.5', '1,000', 'none', -1, 1.5, NaN, false, null]) {
      expect(() => parseConfig({ ANONYMOUS_LINKS_PER_DAY: value })).toThrow('ANONYMOUS_LINKS_PER_DAY');
      expect(() => parseConfig({ ANONYMOUS_BYTES_PER_DAY: value })).toThrow('ANONYMOUS_BYTES_PER_DAY');
    }
  });
});
