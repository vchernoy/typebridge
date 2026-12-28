/** Immutable production route pair; loopback is an explicit local-only harness seam.
 * Never use a URL or host supplied by a received capability, query or runtime preference. */
export const LIVE_SITE_ORIGIN = 'https://typebridge.net';
export const LIVE_API_BASE = 'https://api.typebridge.net/api/v1';

function loopback(origin: string): boolean {
  try {
    const url = new URL(origin);
    return origin === url.origin && url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch { return false; }
}

export function trustedLiveApi(siteOrigin: string, configured?: string): string {
  const expected = siteOrigin === LIVE_SITE_ORIGIN ? LIVE_API_BASE : loopback(siteOrigin) ? siteOrigin + '/api/v1' : '';
  if (!expected) throw new Error('Invalid live site');
  if (configured === undefined) return expected;
  // Exact canonical spelling; avoid URL-parser normalization of userinfo, encoded
  // paths, whitespace, default ports, lookalike hosts or fragments.
  if (configured === expected || configured === expected + '/') return expected;
  if (loopback(siteOrigin)) {
    const site = new URL(siteOrigin), api = new URL(configured);
    const base = api.origin + '/api/v1';
    // Local cross-origin browser test: same loopback host, distinct port only.
    if (loopback(api.origin) && api.hostname === site.hostname &&
      (configured === base || configured === base + '/')) return base;
  }
  throw new Error('Invalid live API configuration');
}

/** In real browser pages use the actual origin. Node-only in-process tests
 * infer the canonical production site or loopback; never infer arbitrary HTTPS. */
export function liveClientSiteOrigin(api: string): string {
  if (typeof location !== 'undefined') return location.origin;
  if (api === LIVE_API_BASE || api === LIVE_API_BASE + '/') return LIVE_SITE_ORIGIN;
  const origin = new URL(api).origin;
  if (loopback(origin)) return origin;
  throw new Error('Invalid live API configuration');
}
