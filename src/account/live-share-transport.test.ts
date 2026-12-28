import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { accountTestServer, TEST_API, TEST_ORIGIN, testToken } from '../../server/src/test-account-server';
import { LiveShareStore } from '../../server/src/live-share-store';
import { AccountClient } from './client';
import { generateKey, sealLiveDocument, wrapLiveKey, toBase64Url } from './keys';
import { newLiveId, newLiveToken, liveTokenHash, liveShareHref, consumeLiveLink } from './live-share-link';
import { createRecipientLiveStore, readLiveJson, trustedLiveOrigin } from './live-share-transport';
import { setUpAccount, saveDocument, openStoredDocument } from './session';
import type { LiveIdentity } from './live-share-protocol';

const NOW = 1_700_000_000_000;
const initial = { title: 'Document', text: 'secret original 👋', format: 'markdown' } as const;
const edited = { ...initial, text: 'secret remote edit' };
const signal = () => new AbortController().signal;

async function fixture(role: 'view' | 'edit' = 'edit') {
  const server = accountTestServer({ now: NOW });
  server.deps.liveShare = new LiveShareStore(server.d1, server.r2, newLiveId);
  const auth = await testToken('user_a', NOW);
  const client = new AccountClient(TEST_API, async () => auth, server.fetch);
  const unlocked = await setUpAccount(client), originalId = newLiveId();
  await saveDocument(client, unlocked, originalId, 0, { title: initial.title, content: { text: initial.text, format: initial.format } });
  const original = await client.get(originalId);
  const liveKey = await generateKey(), token = newLiveToken();
  const identity: LiveIdentity = { id: newLiveId(), generation: newLiveId(), revision: 1, commitId: newLiveId(), epoch: 1 };
  const result = await server.fetch(TEST_API + '/live/' + identity.id, { method: 'POST', headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ generation: identity.generation, nextCommitId: identity.commitId, keyId: unlocked.keyId,
      tokenHash: await liveTokenHash(token), role, expiresAt: NOW + 60_000,
      original: { id: originalId, revision: 1, fingerprint: original?.fingerprint },
      wrappedKey: await wrapLiveKey(unlocked.masterKey, liveKey, identity.id, identity.generation, 1, originalId),
      content: await sealLiveDocument(liveKey, identity, initial) }) });
  expect(result.status).toBe(201);
  const href = await liveShareHref('/editor.html', identity, token, liveKey);
  const key = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', liveKey)));
  return { server, client, unlocked, originalId, identity, href, token, key, auth };
}

function consume(href: string) {
  const url = new URL(href, TEST_ORIGIN), replaced = vi.fn();
  const result = consumeLiveLink(url, { replaceState: replaced });
  expect(result.kind).toBe('live');
  if (result.kind !== 'live') throw new Error('Unexpected route');
  expect(replaced).toHaveBeenCalledExactlyOnceWith(null, '', '/editor.html?live=1');
  return { ...result, replaced };
}

describe('strict live link fragment lifecycle', () => {
  it('scrubs before exposing opaque capability, and reload without fragment fails closed', async () => {
    const f = await fixture();
    expect(new URL(f.href, TEST_ORIGIN).search).toBe('?live=1');
    const consumed = consume(f.href);
    expect(JSON.stringify(consumed.capability)).not.toContain(f.token);
    expect(JSON.stringify(consumed.capability)).not.toContain(f.key);
    expect((await consumed.capability.importKey()).extractable).toBe(false);
    const replaced = vi.fn();
    expect(consumeLiveLink(new URL('/editor.html?live=1', TEST_ORIGIN), { replaceState: replaced })).toEqual({ kind: 'missing' });
    expect(replaced).toHaveBeenCalledExactlyOnceWith(null, '', '/editor.html?live=1');
    expect(consumeLiveLink(new URL('/editor.html#doc=1.portable', TEST_ORIGIN), { replaceState: vi.fn() })).toEqual({ kind: 'ordinary' });
  });

  it('malformed, wrong route, duplicate query or failed scrub exposes no capability', async () => {
    const f = await fixture();
    for (const href of [f.href + '.garbage', f.href.replace('?live=1', '?live=1&live=1'), f.href.replace('/editor.html', '/other'), f.href.replace('?live=1', ''), f.href.replace(f.key, f.key.slice(0, -1) + 'B')]) {
      const replaceState = vi.fn();
      const result = consumeLiveLink(new URL(href, TEST_ORIGIN), { replaceState });
      expect(result).toEqual({ kind: 'invalid' });
      expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/editor.html?live=1');
    }
    expect(consumeLiveLink(new URL(f.href, TEST_ORIGIN), { replaceState: () => { throw new Error('blocked'); } })).toEqual({ kind: 'scrub_failed' });
    expect(() => trustedLiveOrigin('https://trusted.test/evil')).toThrow();
    expect(() => trustedLiveOrigin('http://remote.test')).toThrow();
  });
});

describe('actual same-origin recipient transport via Worker/SQLite/R2', () => {
  it('independent windows decrypt and CAS; stale writer conflicts, original stays unchanged, no secret in URLs/body', async () => {
    const f = await fixture(), a = consume(f.href), b = consume(f.href);
    const requests: Request[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      expect(a.replaced).toHaveBeenCalled();
      expect(b.replaced).toHaveBeenCalled();
      const request = new Request(url, init);
      requests.push(request.clone());
      expect(new URL(request.url).origin).toBe(TEST_ORIGIN);
      expect(request.url).not.toContain(f.token);
      expect(request.url).not.toContain(f.key);
      expect(request.headers.get('Authorization')).toBe('Live ' + f.token);
      expect(request.credentials).toBe('omit'); expect(request.cache).toBe('no-store');
      expect(request.redirect).toBe('error'); expect(request.referrerPolicy).toBe('no-referrer');
      expect(request.mode).toBe('same-origin');
      if (request.method === 'PUT') {
        const body = await request.clone().text();
        expect(body).not.toContain(f.token); expect(body).not.toContain(f.key); expect(body).not.toContain(edited.text);
      }
      return f.server.fetch(url, init);
    };
    const one = await createRecipientLiveStore(TEST_ORIGIN, a.capability, fetcher);
    const two = await createRecipientLiveStore(TEST_ORIGIN, b.capability, fetcher);
    expect(await one.read(signal())).toEqual({ kind: 'snapshot', snapshot: { identity: f.identity, role: 'edit', content: initial } });
    expect(await two.read(signal())).toEqual({ kind: 'snapshot', snapshot: { identity: f.identity, role: 'edit', content: initial } });
    const saved = await one.commit(f.identity, edited, signal());
    expect(saved.kind).toBe('saved');
    expect(await two.commit(f.identity, { ...initial, text: 'stale' }, signal())).toEqual({ kind: 'conflict' });
    const latest = await two.read(signal());
    expect(latest).toMatchObject({ kind: 'snapshot', snapshot: { content: edited, identity: { revision: 2 } } });
    expect(requests.length).toBe(8);
    expect(await openStoredDocument(f.client, f.unlocked, f.originalId)).toEqual({ revision: 1, title: initial.title, content: { text: initial.text, format: initial.format } });
  });

  it('View cannot PUT, wrong key cannot decrypt, and revoke denies both existing windows', async () => {
    const f = await fixture('view'), consumed = consume(f.href);
    const fetcher = vi.fn(f.server.fetch);
    const one = await createRecipientLiveStore(TEST_ORIGIN, consumed.capability, fetcher);
    expect(await one.read(signal())).toMatchObject({ kind: 'snapshot', snapshot: { role: 'view' } });
    expect(await one.commit(f.identity, edited, signal())).toEqual({ kind: 'denied' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const wrong = consume(f.href.replace(f.key, newLiveToken()));
    expect(await (await createRecipientLiveStore(TEST_ORIGIN, wrong.capability, f.server.fetch)).read(signal())).toEqual({ kind: 'unavailable' });
    const revoke = await f.server.fetch(TEST_API + '/live/' + f.identity.id + '/revoke', { method: 'POST', headers: { Authorization: 'Bearer ' + f.auth, 'Content-Type': 'application/json' }, body: JSON.stringify(f.identity) });
    expect(revoke.status).toBe(200);
    expect(await one.read(signal())).toEqual({ kind: 'denied' });
    const two = await createRecipientLiveStore(TEST_ORIGIN, consume(f.href).capability, f.server.fetch);
    expect(await two.read(signal())).toEqual({ kind: 'denied' });
  });

  it('pins generation/epoch and never starts a request for an aborted read', async () => {
    const f = await fixture();
    const altered = consume(f.href.replace(f.identity.generation, randomBytes(16).toString('hex')));
    const fetcher = vi.fn(f.server.fetch);
    const store = await createRecipientLiveStore(TEST_ORIGIN, altered.capability, fetcher);
    expect(await store.read(signal())).toEqual({ kind: 'denied' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const c = new AbortController(); c.abort();
    expect(await store.read(c.signal)).toEqual({ kind: 'unavailable' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await readLiveJson(new Response('x'.repeat(4 * 1024 * 1024 + 4097)))).toBeUndefined();
  });
});
