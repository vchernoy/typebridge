import { describe, expect, it, vi } from 'vitest';
import { readerShortLinkAccount } from './short-link-account';

describe('reader short-link account', () => {
  it('is absent in builds without accounts', () => {
    expect(readerShortLinkAccount(false)).toBeNull();
  });

  it('loads nothing until Sign in is pressed, then uses the page account', async () => {
    const account = { shortLinkExpiries: vi.fn(async () => [1, 3, 7, 'never'] as const), sessionToken: vi.fn(async () => 't'), signInAndLoad: vi.fn(async () => true), state: { kind: 'needs-setup' } };
    const load = vi.fn(async () => ({ pageAccountOrNull: () => account }) as never);
    const api = readerShortLinkAccount(true, load)!;
    expect(await api.expiries()).toBeNull();
    expect(await api.token()).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(await api.signIn!()).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
    expect(await api.expiries()).toEqual([1, 3, 7, 'never']);
    expect(await api.token()).toBe('t');
  });

  it('reports a cancelled sign-in', async () => {
    const account = { shortLinkExpiries: async () => null, sessionToken: async () => null, signInAndLoad: async () => false };
    const api = readerShortLinkAccount(true, async () => ({ pageAccountOrNull: () => account }) as never)!;
    expect(await api.signIn!()).toBe(false);
    expect(await api.expiries()).toBeNull();
  });

  it('signs out a sign-in that the first account check refused (#642)', async () => {
    const signOut = vi.fn(async () => Promise.reject(new Error('offline')));
    const account = { signInAndLoad: async () => true, state: { kind: 'signed-out' }, signOut };
    const api = readerShortLinkAccount(true, async () => ({ pageAccountOrNull: () => account }) as never)!;
    expect(await api.signIn!()).toBe('expired');
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
