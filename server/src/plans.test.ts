import { describe, expect, it } from 'vitest';
import { accountTestServer, TEST_API, testToken } from './test-account-server';

const NOW = Date.UTC(2026, 11, 5, 12);
const DAY = 86_400_000;
const BLOB = new Uint8Array([1, ...new Array(40).fill(7)]);

async function setup() {
  const server = accountTestServer({ now: NOW, env: { ACCOUNT_UNLIMITED_USERS: 'user_owner' } });
  const tokens = { owner: await testToken('user_owner', NOW), a: await testToken('user_a', NOW), stranger: await testToken('user_x', NOW), expired: await testToken('user_owner', NOW - 120_000) };
  const auth = (who?: keyof typeof tokens): Record<string, string> => (who ? { Authorization: `Bearer ${tokens[who]}` } : {});
  const create = async (expires: string, who?: keyof typeof tokens) => {
    const response = await server.fetch(`${TEST_API}/s?expires=${expires}`, { method: 'POST', body: BLOB, headers: auth(who) });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { server, create, auth };
}

describe('plans (#435)', () => {
  it('tells a signed-in user their plan and short-link expiries', async () => {
    const { server, auth } = await setup();
    const me = async (who: 'owner' | 'a') => (await server.fetch(`${TEST_API}/me`, { headers: auth(who) })).json();
    expect(await me('owner')).toEqual({ userId: 'user_owner', plan: 'owner', shortLinkExpiries: [1, 3, 7, 'never'] });
    expect(await me('a')).toEqual({ userId: 'user_a', plan: 'free', shortLinkExpiries: [1, 3, 7] });
  });

  it('lets a signed-in owner make a link that never expires, recorded only as the owner', async () => {
    const { server, create } = await setup();
    const made = await create('never', 'owner');
    expect(made.status).toBe(201);
    expect(made.body.expiresAt).toBeNull();
    expect((await server.deps.store.getMeta(made.body.id as string))?.ownerId).toBe('owner');
    expect((await create('365', 'owner')).body.expiresAt).toBe(NOW + 365 * DAY);
  });

  it('keeps everyone else on the free expiries, signed in or not', async () => {
    const { create } = await setup();
    expect((await create('never', 'a')).body).toEqual({ error: 'expiry_not_allowed' });
    expect((await create('never')).body).toEqual({ error: 'expiry_not_allowed' });
    const free = await create('7', 'a');
    expect(free.status).toBe(201);
    expect(free.body.expiresAt).toBe(NOW + 7 * DAY);
  });

  it('leaves links of signed-in people out of the daily total for links without an account', async () => {
    const { server, create } = await setup();
    server.deps.config.anonymousPerDay = { links: 1, bytes: 1000 };
    for (const who of ['a', 'owner', undefined] as const) expect((await create('1', who)).status).toBe(201);
    expect(await create('1')).toEqual({ status: 503, body: { error: 'daily_limit' } });
    expect((await create('1', 'a')).status).toBe(201);
  });

  it('refuses a session that does not check out instead of treating it as anonymous', async () => {
    const { create } = await setup();
    expect(await create('never', 'expired')).toEqual({ status: 401, body: { error: 'token_expired' } });
    expect(await create('never', 'stranger')).toEqual({ status: 403, body: { error: 'not_invited' } });
  });

  it('lets a signed-in owner change the expiry of an existing link, and nobody else', async () => {
    const { server, create, auth } = await setup();
    const { body } = await create('1');
    const patch = (who: 'owner' | 'a') => server.fetch(`${TEST_API}/s/${body.id as string}?expires=never`, { method: 'PATCH', headers: auth(who) });
    expect((await patch('a')).status).toBe(403);
    const patched = await patch('owner');
    expect(patched.status).toBe(200);
    expect(await patched.json()).toEqual({ expiresAt: null });
  });
});
