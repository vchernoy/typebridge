import { describe, expect, it, vi } from 'vitest';
import { LIVE_API_BASE, LIVE_SITE_ORIGIN, trustedLiveApi } from './live-api-origin';
import { AccountClient } from './client';

describe('pinned Live Share API origin', () => {
  it('accepts the deployed site/API pair and explicit loopback fixture only', () => {
    expect(trustedLiveApi(LIVE_SITE_ORIGIN)).toBe(LIVE_API_BASE);
    expect(trustedLiveApi(LIVE_SITE_ORIGIN, LIVE_API_BASE + '/')).toBe(LIVE_API_BASE);
    expect(trustedLiveApi('http://127.0.0.1:4179')).toBe('http://127.0.0.1:4179/api/v1');
    expect(trustedLiveApi('http://127.0.0.1:4179', 'http://127.0.0.1:4180/api/v1')).toBe('http://127.0.0.1:4180/api/v1');
    for (const site of ['https://evil.example', 'https://api.typebridge.net', 'http://typebridge.net', 'https://typebridge.net:443', 'null']) {
      expect(() => trustedLiveApi(site)).toThrow();
    }
    for (const api of ['', 'https://typebridge.net/api/v1', 'https://evil.example/api/v1',
      'https://api.typebridge.net.evil.example/api/v1', 'https://api.typebridge.net:443/api/v1',
      'https://api.typebridge.net/api/v1?x=1', 'https://api.typebridge.net/api/v1#x',
      'https://foo@api.typebridge.net/api/v1', 'https://api.typebridge.net/api/%76%31',
      ' https://api.typebridge.net/api/v1', 'http://api.typebridge.net/api/v1', 'http://127.0.0.1:4180/api/v1']) {
      expect(() => trustedLiveApi(LIVE_SITE_ORIGIN, api)).toThrow();
    }
    expect(() => trustedLiveApi('http://127.0.0.1:4179', 'http://localhost:4180/api/v1')).toThrow();
    expect(() => trustedLiveApi('http://127.0.0.1:4179', LIVE_API_BASE)).toThrow();
  });

  it('validates endpoint before acquiring the owner session token; sends no credentials or referrer', async () => {
    const token = vi.fn(async () => 'synthetic-owner-session');
    const requests: Request[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      requests.push(new Request(input, init));
      return new Response('{"role":"view"}', { status: 200 });
    };
    vi.stubGlobal('location', { origin: LIVE_SITE_ORIGIN });
    try {
      const wrong = new AccountClient('https://evil.example/api/v1', token, fetcher);
      await expect(wrong.liveOwnerHead('a'.repeat(32))).rejects.toThrow();
      expect(token).not.toHaveBeenCalled();
      expect(requests).toHaveLength(0);
      const owner = new AccountClient(LIVE_API_BASE, token, fetcher);
      await owner.liveOwnerHead('a'.repeat(32));
      expect(token).toHaveBeenCalledOnce();
      expect(requests).toHaveLength(1);
      const request = requests[0]!;
      expect(new URL(request.url).origin).toBe('https://api.typebridge.net');
      expect(request.mode).toBe('cors');
      expect(request.redirect).toBe('error');
      expect(request.credentials).toBe('omit');
      expect(request.cache).toBe('no-store');
      expect(request.referrerPolicy).toBe('no-referrer');
      expect(request.headers.get('Authorization')).toBe('Bearer synthetic-owner-session');
    } finally { vi.unstubAllGlobals(); }
  });
});
