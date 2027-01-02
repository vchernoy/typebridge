import { describe, expect, it } from 'vitest';
import { handle, parseConfig, sha256Hex, type Deps } from '../../server/src/api';
import { MemoryStore } from '../../server/src/store';
import { decodeSharePayload, encodeSharePayload } from './share-link';
import {
  createShortLink, decryptShort, deleteShortLink, encryptShort, openShortLink, parseShortFragment, readOwnerKey,
  rememberCreatedShortLink, forgetCreatedShortLink, listCreatedShortLinks, shortLinksAvailable, shortUrl, writeOwnerKey, CREATED_SHORT_LINKS_STORAGE,
} from './short-link';

const API = 'https://api.typebridge.test/api/v1';
const BASE = 'https://typebridge.net/';
const OWNER_KEY = 'owner-key-for-tests-only';
const DAY = 86_400_000;

/** The real API handler behind a fetch, so client and server are tested together. */
async function server() {
  const store = new MemoryStore();
  let now = Date.UTC(2026, 11, 3);
  const deps: Deps = {
    store,
    config: parseConfig({ OWNER_KEY_SHA256: await sha256Hex(OWNER_KEY) }),
    now: () => now,
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
  };
  const requests: Request[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return handle(new Request(request, { headers: { ...Object.fromEntries(request.headers), Origin: 'https://typebridge.net' } }), deps);
  }) as typeof fetch;
  return { store, config: deps.config, fetchImpl, requests, advance: (ms: number) => (now += ms) };
}

async function compactPayload(text: string): Promise<string> {
  const encoded = await encodeSharePayload({ title: 'Заметка', text, format: 'markdown', view: 'rendered', edit: true }, { compact: true, inputSnapshots: true });
  if (!encoded.ok) throw new Error('encode failed');
  return encoded.payload;
}

describe('short links', () => {
  it('round-trips a document through the API with a link of about 60 characters', async () => {
    const { fetchImpl, requests, store } = await server();
    const payload = await compactPayload('Привет, мир! '.repeat(500));
    expect(payload.startsWith('3.')).toBe(true);
    const made = await createShortLink({ payload, base: BASE, expires: 3, api: API }, fetchImpl);
    if (!made.ok) throw new Error(made.reason);
    expect(made.url.length).toBeLessThanOrEqual(60);
    expect(made.url).toMatch(/^https:\/\/typebridge\.net\/s\/#[0-9A-Za-z]{10}\.[A-Za-z0-9_-]{22}$/);

    const key = made.url.split('.').pop()!;
    for (const request of requests) {
      expect(request.url).not.toContain(key);
      expect([...request.headers.values()].join(' ')).not.toContain(key);
    }
    // The server holds ciphertext only: neither the text nor the compressed payload is in it.
    const stored = [...store.rows.values()][0].bytes;
    const plain = Uint8Array.from(atob(payload.slice(2).replace(/-/g, '+').replace(/_/g, '/') + '=='.slice(0, (4 - ((payload.length - 2) % 4)) % 4)), (c) => c.charCodeAt(0));
    expect(stored.length).toBe(1 + 12 + plain.length + 16);
    expect(new TextDecoder().decode(stored)).not.toContain('Привет');

    const link = parseShortFragment(new URL(made.url).hash)!;
    const opened = await openShortLink(link, { api: API }, fetchImpl);
    // Made with a 3-day expiry: the server's X-Expires-At comes back with the payload.
    expect(opened).toEqual({ ok: true, payload, expiresAt: made.expiresAt });
    expect(opened.ok && typeof opened.expiresAt).toBe('number');
    const decoded = await decodeSharePayload(opened.ok ? opened.payload : undefined, { inputSnapshots: true });
    expect(decoded.ok && decoded.document.title).toBe('Заметка');
  });

  it('explains missing, expired, deleted and wrongly keyed links', async () => {
    const { fetchImpl, advance } = await server();
    const made = await createShortLink({ payload: await compactPayload('text'), base: BASE, expires: 1, api: API }, fetchImpl);
    if (!made.ok) throw new Error(made.reason);
    const link = parseShortFragment(new URL(made.url).hash)!;
    const otherKey = (await encryptShort(new Uint8Array([1]))).key;
    expect(await openShortLink({ id: link.id, key: otherKey }, { api: API }, fetchImpl)).toEqual({ ok: false, reason: 'damaged' });
    expect(await openShortLink({ id: 'AAAAAAAAAA', key: link.key }, { api: API }, fetchImpl)).toEqual({ ok: false, reason: 'missing' });
    advance(DAY);
    expect(await openShortLink(link, { api: API }, fetchImpl)).toEqual({ ok: false, reason: 'expired' });

    const second = await createShortLink({ payload: await compactPayload('text'), base: BASE, expires: 7, api: API }, fetchImpl);
    if (!second.ok) throw new Error(second.reason);
    expect(await deleteShortLink(second.id, 'wrong', { api: API }, fetchImpl)).toBe(false);
    expect(await deleteShortLink(second.id, second.deleteToken, { api: API }, fetchImpl)).toBe(true);
    expect(await openShortLink(parseShortFragment(new URL(second.url).hash)!, { api: API }, fetchImpl)).toEqual({ ok: false, reason: 'missing' });
    const offline = (async () => { throw new TypeError('offline'); }) as typeof fetch;
    expect(await openShortLink(link, { api: API }, offline)).toEqual({ ok: false, reason: 'offline' });
    // Headers arrived, then the connection dropped mid-body.
    const cut = (async () => new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('reset')); } }), { status: 200 })) as typeof fetch;
    expect(await openShortLink(link, { api: API }, cut)).toEqual({ ok: false, reason: 'offline' });
  });

  it('allows never only with the owner key', async () => {
    const { fetchImpl } = await server();
    const payload = await compactPayload('text');
    expect(await createShortLink({ payload, base: BASE, expires: 'never', api: API }, fetchImpl)).toEqual({ ok: false, reason: 'expiry' });
    expect(await createShortLink({ payload, base: BASE, expires: 'never', ownerKey: 'wrong', api: API }, fetchImpl)).toEqual({ ok: false, reason: 'owner-key' });
    const made = await createShortLink({ payload, base: BASE, expires: 'never', ownerKey: OWNER_KEY, api: API }, fetchImpl);
    expect(made.ok && made.expiresAt).toBeNull();
  });

  it('refuses payloads that are not compact links, and too-large documents', async () => {
    const { fetchImpl } = await server();
    expect(await createShortLink({ payload: '1.abc', base: BASE, expires: 3, api: API }, fetchImpl)).toEqual({ ok: false, reason: 'not-compact' });
    const huge = `3.${'A'.repeat(48_100)}`;
    expect(await createShortLink({ payload: huge, base: BASE, expires: 3, api: API }, fetchImpl)).toEqual({ ok: false, reason: 'too-large' });
  });

  it('tells a used-up daily total from another failure of the service', async () => {
    const { fetchImpl, config } = await server();
    const link = { payload: await compactPayload('text'), base: BASE, expires: 1, api: API } as const;
    config.anonymousPerDay.links = 1;
    expect((await createShortLink(link, fetchImpl)).ok).toBe(true);
    expect(await createShortLink(link, fetchImpl)).toEqual({ ok: false, reason: 'daily-limit' });
    for (const body of ['{"error":"id_collision"}', 'Service unavailable']) {
      expect(await createShortLink(link, async () => new Response(body, { status: 503 }))).toEqual({ ok: false, reason: 'failed' });
    }
  });

  it('detects a tampered blob', async () => {
    const { blob, key } = await encryptShort(new TextEncoder().encode('secret'));
    expect(new TextDecoder().decode((await decryptShort(blob, key)) as Uint8Array)).toBe('secret');
    const tampered = blob.slice();
    tampered[tampered.length - 1] ^= 1;
    expect(await decryptShort(tampered, key)).toBe('damaged');
    const newer = blob.slice();
    newer[0] = 2;
    expect(await decryptShort(newer, key)).toBe('version');
  });

  it('survives a browser that refuses access to localStorage', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });
    try {
      expect(readOwnerKey()).toBe('');
      expect(writeOwnerKey('x')).toBe(false);
      expect(listCreatedShortLinks()).toEqual([]);
      expect(rememberCreatedShortLink({ id: 'AAAAAAAAAA', deleteToken: 't', expiresAt: null, createdAt: 0 })).toBe(false);
      expect(() => forgetCreatedShortLink('AAAAAAAAAA')).not.toThrow();
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it('is unavailable until an API is configured', () => {
    expect(shortLinksAvailable('')).toBe(false);
    expect(shortLinksAvailable(API)).toBe(true);
  });

  it('parses only well-formed fragments', () => {
    const key = 'A'.repeat(22);
    expect(parseShortFragment(`#k3Jd9QxP2a.${key}`)).toEqual({ id: 'k3Jd9QxP2a', key });
    expect(shortUrl(BASE, 'k3Jd9QxP2a', key)).toBe(`https://typebridge.net/s/#k3Jd9QxP2a.${key}`);
    for (const bad of ['', '#', '#doc=1.abc', `#short.${key}`, '#k3Jd9QxP2a.short', `#k3Jd9QxP2a.${key}x`]) {
      expect(parseShortFragment(bad)).toBeUndefined();
    }
  });

  it('keeps the owner key and delete tokens in local storage only', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
    expect(readOwnerKey(storage)).toBe('');
    expect(writeOwnerKey('abc', storage)).toBe(true);
    expect(readOwnerKey(storage)).toBe('abc');
    writeOwnerKey('', storage);
    expect(readOwnerKey(storage)).toBe('');
    const A = 'AAAAAAAAAA';
    const B = 'BBBBBBBBBB';
    expect(rememberCreatedShortLink({ id: A, deleteToken: 't', expiresAt: 10, createdAt: 0 }, storage)).toBe(true);
    rememberCreatedShortLink({ id: B, deleteToken: 'u', expiresAt: null, createdAt: 20 }, storage);
    // The expired record for A is dropped when B is added.
    expect(JSON.parse(map.get(CREATED_SHORT_LINKS_STORAGE)!)).toEqual([{ id: B, deleteToken: 'u', expiresAt: null, createdAt: 20 }]);
    rememberCreatedShortLink({ id: A, deleteToken: 'v', expiresAt: 100, createdAt: 30 }, storage);
    expect(listCreatedShortLinks(50, storage).map((item) => item.id)).toEqual([A, B]);
    forgetCreatedShortLink(B, storage);
    expect(listCreatedShortLinks(50, storage).map((item) => item.id)).toEqual([A]);
    expect(listCreatedShortLinks(100, storage)).toEqual([]);
    map.set(CREATED_SHORT_LINKS_STORAGE, '{broken');
    expect(listCreatedShortLinks(0, storage)).toEqual([]);
  });
});

describe('links kept in this browser to copy again (#568)', () => {
  const memory = () => {
    const map = new Map<string, string>();
    return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key) };
  };
  const link = (id: string, extra: object = {}) => ({
    id, deleteToken: `token-${id}`, expiresAt: 100, createdAt: 1, noPreview: true as const, url: `${BASE}s/#${id}.${'k'.repeat(22)}`, title: `Title ${id}`, documentId: `doc-${id}`, ...extra,
  });
  const bare = (id: string) => ({ id, deleteToken: `token-${id}`, expiresAt: 100, createdAt: 1, noPreview: true });
  const A = 'AAAAAAAAAA';
  const B = 'BBBBBBBBBB';

  it('erases an expired link, with its key, when the list is read', () => {
    const storage = memory();
    rememberCreatedShortLink(link(A), storage);
    rememberCreatedShortLink(link(B, { expiresAt: 200 }), storage);
    expect(listCreatedShortLinks(99, storage)).toHaveLength(2);
    expect(storage.map.get(CREATED_SHORT_LINKS_STORAGE)).toContain(A);
    expect(listCreatedShortLinks(100, storage).map((item) => item.id)).toEqual([B]);
    expect(storage.map.get(CREATED_SHORT_LINKS_STORAGE)).not.toContain(A);
    // A browser that refuses the write still hides the expired link.
    const full = { getItem: storage.getItem, setItem: () => { throw new DOMException('denied', 'QuotaExceededError'); } };
    expect(listCreatedShortLinks(200, full)).toEqual([]);
  });

  it('clears the link, title and document id, and keeps what Delete needs', async () => {
    const { clearCreatedShortLinkText } = await import('./short-link');
    const storage = memory();
    rememberCreatedShortLink(link(A), storage);
    rememberCreatedShortLink(link(B, { noPreview: undefined, previewTitle: 'Public title', expiresAt: null, expiryUnconfirmed: true }), storage);
    clearCreatedShortLinkText(storage, `doc-${A}`);
    expect(listCreatedShortLinks(2, storage).find((item) => item.id === A)).toEqual(bare(A));
    expect(listCreatedShortLinks(2, storage).find((item) => item.id === B)).toMatchObject({ title: `Title ${B}`, documentId: `doc-${B}`, previewTitle: 'Public title' });
    clearCreatedShortLinkText(storage);
    expect(listCreatedShortLinks(2, storage)).toEqual([bare(A), { id: B, deleteToken: `token-${B}`, expiresAt: null, createdAt: 1, expiryUnconfirmed: true, previewTitle: '' }]);
    expect(storage.map.get(CREATED_SHORT_LINKS_STORAGE)).not.toMatch(/kkk|itle [AB]|Public|doc-/);
  });

  it('does not put a cleared link back when its expiry is kept later', async () => {
    const { clearCreatedShortLinkText } = await import('./short-link');
    const storage = memory();
    rememberCreatedShortLink(link(A), storage);
    clearCreatedShortLinkText(storage);
    rememberCreatedShortLink(link(A, { expiresAt: 500 }), storage);
    expect(listCreatedShortLinks(2, storage)).toEqual([{ ...bare(A), expiresAt: 500 }]);
  });

  it('keeps the delete token without the link when storage is nearly full', () => {
    const storage = memory();
    const limited = { ...storage, setItem: (key: string, value: string) => { if (value.length > 400) throw new DOMException('full', 'QuotaExceededError'); storage.setItem(key, value); } };
    expect(rememberCreatedShortLink(link(A, { title: 'long '.repeat(100) }), limited)).toBe(true);
    expect(listCreatedShortLinks(2, limited)).toEqual([bare(A)]);
    // The next link still fits whole, and does not disturb the first.
    expect(rememberCreatedShortLink(link(B), limited)).toBe(true);
    expect(listCreatedShortLinks(2, limited)).toHaveLength(2);
    expect(listCreatedShortLinks(2, limited).find((item) => item.id === B)).toEqual(link(B));
    // Without room for the token itself, nothing is claimed.
    const full = { ...storage, setItem: () => { throw new DOMException('full', 'QuotaExceededError'); } };
    expect(rememberCreatedShortLink(link('CCCCCCCCCC'), full)).toBe(false);
  });

  it('removes a list it cannot read, and reports a refused clear', async () => {
    const { clearCreatedShortLinkText } = await import('./short-link');
    const storage = memory();
    storage.setItem(CREATED_SHORT_LINKS_STORAGE, `[{"url":"${BASE}s/#cut`);
    clearCreatedShortLinkText(storage);
    expect(storage.map.has(CREATED_SHORT_LINKS_STORAGE)).toBe(false);
    rememberCreatedShortLink(link(A), storage);
    expect(() => clearCreatedShortLinkText({ ...storage, setItem: () => { throw new Error('denied'); } })).toThrow('denied');
  });
});

describe('short links with a public preview (#514)', () => {
  it('sends the preview text, points the link at /p/<id> and keeps the key in the fragment', async () => {
    const { fetchImpl, requests, store } = await server();
    const made = await createShortLink(
      { payload: await compactPayload('секрет'), base: BASE, expires: 3, api: API, ownerKey: OWNER_KEY, preview: { title: 'Заметка', description: '' }, previewBase: 'https://api.typebridge.test/p/' },
      fetchImpl,
    );
    if (!made.ok) throw new Error(made.reason);
    expect(made.url).toMatch(/^https:\/\/api\.typebridge\.test\/p\/[0-9A-Za-z]{10}#[A-Za-z0-9_-]{22}$/);
    const sent = new URL(requests[0].url);
    expect(sent.searchParams.get('previewTitle')).toBe('Заметка');
    expect(sent.searchParams.has('previewDescription')).toBe(false);
    expect(sent.href).not.toContain(made.url.split('#')[1]);
    expect([...store.rows.values()][0].meta.preview).toEqual({ title: 'Заметка', description: '' });
  });

  it('reports an anonymous preview as refused, and makes ordinary links without one', async () => {
    const { fetchImpl } = await server();
    const payload = await compactPayload('text');
    expect(await createShortLink({ payload, base: BASE, expires: 3, api: API, preview: { title: 'x', description: '' } }, fetchImpl)).toEqual({ ok: false, reason: 'preview' });
    const plain = await createShortLink({ payload, base: BASE, expires: 3, api: API }, fetchImpl);
    expect(plain.ok && plain.url.startsWith(`${BASE}s/#`)).toBe(true);
  });

  it('removes the preview and keeps the link', async () => {
    const { removeShortLinkPreview } = await import('./short-link');
    const { fetchImpl, store, requests } = await server();
    const made = await createShortLink({ payload: await compactPayload('text'), base: BASE, expires: 1, api: API, ownerKey: OWNER_KEY, preview: { title: 'Public title', description: '' } }, fetchImpl);
    if (!made.ok) throw new Error(made.reason);
    const remove = (impl: typeof fetch = fetchImpl) => removeShortLinkPreview(made.id, made.deleteToken, { api: API }, impl);
    expect(await remove()).toBe('deleted');
    expect(requests.at(-1)!.url).toBe(`${API}/s/${made.id}/preview`);
    expect(store.rows.get(made.id)!.meta.preview).toBeNull();
    expect(await remove()).toBe('deleted'); // Safe to repeat.
    // A server from before this feature has no such route: that is a failure, not a missing link.
    expect(await remove((async () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404 })) as typeof fetch)).toBe('failed');
    expect(await remove((async () => { throw new TypeError('offline'); }) as typeof fetch)).toBe('failed');
    expect(await deleteShortLink(made.id, made.deleteToken, { api: API }, fetchImpl)).toBe(true);
    expect(await remove()).toBe('gone');
  });

  it('keeps the public title with the record until the preview is removed', async () => {
    const { forgetShortLinkPreview } = await import('./short-link');
    const map = new Map<string, string>();
    const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
    const link = { id: 'AbCdEfGhIj', deleteToken: 't', expiresAt: null, createdAt: 1, previewTitle: 'Public title' };
    const other = { id: 'ZyXwVuTsRq', deleteToken: 'u', expiresAt: null, createdAt: 2, previewTitle: 'Another' };
    rememberCreatedShortLink(link, storage);
    rememberCreatedShortLink(other, storage);
    expect(listCreatedShortLinks(3, storage)).toEqual([other, link]);
    forgetShortLinkPreview(link.id, storage);
    expect(listCreatedShortLinks(3, storage)).toEqual([other, { id: link.id, deleteToken: 't', expiresAt: null, createdAt: 1, noPreview: true }]);
    expect(map.get(CREATED_SHORT_LINKS_STORAGE)).not.toContain('Public title');
    // A link taken off the list meanwhile is not put back.
    forgetCreatedShortLink(link.id, storage);
    forgetShortLinkPreview(link.id, storage);
    expect(listCreatedShortLinks(3, storage)).toEqual([other]);
  });

  it('tells a link without a preview from an older record that says nothing (#622)', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
    const older = { id: 'AbCdEfGhIj', deleteToken: 't', expiresAt: null, createdAt: 1 };
    const plain = { id: 'ZyXwVuTsRq', deleteToken: 'u', expiresAt: null, createdAt: 2, noPreview: true as const };
    rememberCreatedShortLink(older, storage);
    rememberCreatedShortLink(plain, storage);
    expect(listCreatedShortLinks(3, storage)).toEqual([plain, older]);
  });

  it('derives the preview base from the API origin', async () => {
    const { previewBaseFor } = await import('./short-link');
    expect(previewBaseFor('https://api.typebridge.net/api/v1')).toBe('https://api.typebridge.net/p/');
    expect(previewBaseFor('')).toBe('');
  });
});

describe('links whose delete token cannot be kept (#521)', () => {
  it('knows whether the list of made links can be written', async () => {
    const { canKeepCreatedShortLinks } = await import('./short-link');
    const map = new Map<string, string>();
    const writable = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
    expect(canKeepCreatedShortLinks(writable)).toBe(true);
    expect(map.get(CREATED_SHORT_LINKS_STORAGE)).toBe('[]');
    map.set(CREATED_SHORT_LINKS_STORAGE, '[{"kept":1}]');
    expect(canKeepCreatedShortLinks(writable)).toBe(true);
    expect(map.get(CREATED_SHORT_LINKS_STORAGE)).toBe('[{"kept":1}]');
    const refusing = { getItem: () => null, setItem: () => { throw new DOMException('denied', 'QuotaExceededError'); } };
    expect(canKeepCreatedShortLinks(refusing)).toBe(false);
  });

  it('tries the delete again after a failure, and counts a later 403 as already gone', async () => {
    const { discardShortLink } = await import('./short-link');
    const answers = [0, 503, 204];
    const seen: number[] = [];
    const fetchImpl = (async () => {
      const status = answers.shift()!;
      seen.push(status);
      if (status === 0) throw new TypeError('offline');
      return new Response(null, { status });
    }) as typeof fetch;
    expect(await discardShortLink('AbCdEfGhIj', 'token', { api: API, waits: [0, 0] }, fetchImpl)).toBe(true);
    expect(seen).toEqual([0, 503, 204]);
    const lostAnswer = [0, 403];
    const second = (async () => {
      const status = lostAnswer.shift()!;
      if (status === 0) throw new TypeError('reply lost');
      return new Response(null, { status });
    }) as typeof fetch;
    expect(await discardShortLink('AbCdEfGhIj', 'token', { api: API, waits: [0] }, second)).toBe(true);
    // A first 403 is a refusal, not success.
    expect(await discardShortLink('AbCdEfGhIj', 'token', { api: API, waits: [] }, (async () => new Response(null, { status: 403 })) as typeof fetch)).toBe(false);
  });

  it('keeps an undeletable link pending and deletes it on a later retry', async () => {
    const { keepDiscarding, retryPendingDiscards } = await import('./short-link');
    let online = false;
    const fetchImpl = (async () => {
      if (!online) throw new TypeError('offline');
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    expect(await keepDiscarding('ZyXwVuTsRq', 'token', { waits: [0] }, fetchImpl)).toBe(false);
    expect(await retryPendingDiscards(fetchImpl)).toBe(1);
    online = true;
    expect(await retryPendingDiscards(fetchImpl)).toBe(0);
  });

  it('counts a 403 on a retry as gone: an earlier delete reached the server and only its reply was lost', async () => {
    const { keepDiscarding, retryPendingDiscards } = await import('./short-link');
    const { fetchImpl, store } = await server();
    const made = await createShortLink({ payload: await compactPayload('text'), base: BASE, expires: 1, api: API }, fetchImpl);
    if (!made.ok) throw new Error(made.reason);
    // keepDiscarding uses the build's API base; point it at the test server.
    const atApi = ((input: RequestInfo | URL, init?: RequestInit) => fetchImpl(`${API}${String(input).replace(/^.*?\/s\//, '/s/')}`, init)) as typeof fetch;
    // The DELETE is applied, but its reply never arrives.
    const lossy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      await atApi(input, init);
      throw new TypeError('reply lost');
    }) as typeof fetch;
    expect(await keepDiscarding(made.id, made.deleteToken, { waits: [] }, lossy)).toBe(false);
    expect(store.rows.size).toBe(0);
    // The retry's 403 means the earlier attempt deleted it; it is no longer pending.
    expect(await retryPendingDiscards(atApi)).toBe(0);
  });

  it('tells a deleted listed link from one the server no longer has', async () => {
    const { deleteCreatedShortLink } = await import('./short-link');
    const { fetchImpl } = await server();
    const made = await createShortLink({ payload: await compactPayload('text'), base: BASE, expires: 1, api: API }, fetchImpl);
    if (!made.ok) throw new Error(made.reason);
    expect(await deleteCreatedShortLink(made.id, made.deleteToken, { api: API }, fetchImpl)).toBe('deleted');
    expect(await deleteCreatedShortLink(made.id, made.deleteToken, { api: API }, fetchImpl)).toBe('gone');
    expect(await deleteCreatedShortLink(made.id, made.deleteToken, { api: API }, (async () => { throw new TypeError('offline'); }) as typeof fetch)).toBe('failed');
    const otherRefusal = (async () => new Response(JSON.stringify({ error: 'origin_not_allowed' }), { status: 403 })) as typeof fetch;
    expect(await deleteCreatedShortLink(made.id, made.deleteToken, { api: API }, otherRefusal)).toBe('failed');
  });

  it('keeps a record whose expiry is unconfirmed listed with no expiry, and never prunes it', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
    const now = Date.UTC(2026, 11, 3);
    expect(rememberCreatedShortLink({ id: 'AbCdEfGhIj', deleteToken: 't', expiresAt: null, createdAt: now, expiryUnconfirmed: true }, storage)).toBe(true);
    // Much later, another link is kept: the unconfirmed one is not pruned and is still listed.
    expect(rememberCreatedShortLink({ id: 'ZyXwVuTsRq', deleteToken: 'u', expiresAt: now + 400 * DAY, createdAt: now + 365 * DAY }, storage)).toBe(true);
    expect(listCreatedShortLinks(now + 365 * DAY, storage).map((item) => [item.id, item.expiresAt, item.expiryUnconfirmed])).toEqual([['ZyXwVuTsRq', now + 400 * DAY, undefined], ['AbCdEfGhIj', null, true]]);
  });
});

describe('changing a link expiry (#521)', () => {
  it('extends with the owner key and refuses without it', async () => {
    const { setShortLinkExpiry } = await import('./short-link');
    const { fetchImpl, store } = await server();
    const made = await createShortLink({ payload: await compactPayload('text'), base: BASE, expires: 1, api: API, ownerKey: OWNER_KEY }, fetchImpl);
    if (!made.ok) throw new Error(made.reason);
    // A refusal is a known outcome: nothing changed.
    expect(await setShortLinkExpiry(made.id, 'never', { bearer: 'not-the-key', api: API }, fetchImpl)).toEqual({ ok: false, unknown: false });
    expect(await setShortLinkExpiry(made.id, 'never', { bearer: OWNER_KEY, api: API }, fetchImpl)).toEqual({ ok: true, expiresAt: null });
    expect(store.rows.get(made.id)!.meta.expiresAt).toBeNull();
  });

  it('treats a lost reply or a server error as an unknown outcome', async () => {
    const { setShortLinkExpiry } = await import('./short-link');
    const { fetchImpl, store } = await server();
    const made = await createShortLink({ payload: await compactPayload('text'), base: BASE, expires: 1, api: API, ownerKey: OWNER_KEY }, fetchImpl);
    if (!made.ok) throw new Error(made.reason);
    const lossy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      await fetchImpl(input, init);
      throw new TypeError('reply lost');
    }) as typeof fetch;
    expect(await setShortLinkExpiry(made.id, 'never', { bearer: OWNER_KEY, api: API }, lossy)).toEqual({ ok: false, unknown: true });
    expect(store.rows.get(made.id)!.meta.expiresAt).toBeNull();
    const failing = (async () => new Response(null, { status: 502 })) as typeof fetch;
    expect(await setShortLinkExpiry(made.id, 'never', { bearer: OWNER_KEY, api: API }, failing)).toEqual({ ok: false, unknown: true });
  });
});
