import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildReadingCsp, clerkOriginFromPublishableKey, injectReadingCsp, readingCspOrigins } from './reading-csp';

describe('reading-page CSP builder (#677)', () => {
  it('decodes Clerk publishable keys into https origins and rejects malformed keys', () => {
    expect(clerkOriginFromPublishableKey('clerk:pk_live_Y2xlcmsudHlwZWJyaWRnZS5uZXQk'.slice('clerk:'.length))).toBe('https://clerk.typebridge.net');
    expect(clerkOriginFromPublishableKey('pk_test_b3Blbi1zcXVpcnJlbC03Mzc1LmNsZXJrLmFjY291bnRzLmRldiQ')).toBe('https://open-squirrel-7375.clerk.accounts.dev');
    expect(clerkOriginFromPublishableKey('pk_live_not_a_host')).toBeUndefined();
    expect(clerkOriginFromPublishableKey('pk_live_')).toBeUndefined();
    expect(clerkOriginFromPublishableKey('secret_key')).toBeUndefined();
    for (const badHost of ['a..b$', '.a.com$', 'a.com.$', '-bad.com$', 'bad-.com$', 'a.com:8443$', 'a.com/x$']) {
      const encoded = Buffer.from(badHost, 'utf8').toString('base64url');
      expect(clerkOriginFromPublishableKey(`pk_live_${encoded}`)).toBeUndefined();
    }
  });

  it('scopes connect-src origins per page and build environment', () => {
    const env = {
      VITE_SHORT_LINK_API: 'https://api.typebridge.net/api/v1',
      VITE_ACCOUNT_API: 'https://api.typebridge.net/api/v1',
      VITE_ACCOUNT_SIGN_IN: 'clerk:pk_live_Y2xlcmsudHlwZWJyaWRnZS5uZXQk',
    };
    expect(readingCspOrigins(env, 'embed')).toEqual([]);
    expect(readingCspOrigins(env, 'short')).toEqual(['https://api.typebridge.net']);
    expect(readingCspOrigins(env, 'read')).toEqual(['https://api.typebridge.net', 'https://clerk.typebridge.net']);

    expect(readingCspOrigins({ VITE_ACCOUNT_SIGN_IN: 'test:https://signin.typebridge.test/token' }, 'read')).toEqual([
      'https://signin.typebridge.test',
    ]);
    expect(readingCspOrigins({ VITE_SHORT_LINK_API: 'javascript:alert(1)' }, 'short')).toEqual([]);
  });

  it('hashes real inline theme scripts and keeps script-src free of unsafe-inline/unsafe-eval', () => {
    const readHtml = readFileSync('read.html', 'utf8');
    const shortHtml = readFileSync('s/index.html', 'utf8');
    const embedHtml = readFileSync('embed.html', 'utf8');

    const themeBody = readHtml.match(/<script>([\s\S]*?)<\/script>/)![1];
    const themeHash = `'sha256-${createHash('sha256').update(themeBody, 'utf8').digest('base64')}'`;

    const readCsp = buildReadingCsp(readHtml, 'read', {});
    expect(readCsp).toContain(`script-src 'self' 'wasm-unsafe-eval' ${themeHash}`);
    expect(readCsp).toContain("connect-src 'self'");
    expect(readCsp).toContain("form-action 'none'");
    expect(readCsp).toContain("base-uri 'none'");
    expect(readCsp).toContain("object-src 'none'");
    expect(readCsp).toContain("frame-src 'none'");
    expect(readCsp).not.toContain('frame-ancestors');
    expect(readCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(readCsp).not.toMatch(/script-src[^;]*'unsafe-eval'/);

    const shortCsp = buildReadingCsp(shortHtml, 'short', { VITE_SHORT_LINK_API: 'https://api.typebridge.test/api/v1' });
    expect(shortCsp).toContain(`script-src 'self' ${themeHash}`);
    expect(shortCsp).not.toContain('wasm-unsafe-eval');
    expect(shortCsp).toContain("connect-src 'self' https://api.typebridge.test");

    const embedCsp = buildReadingCsp(embedHtml, 'embed', { VITE_SHORT_LINK_API: 'https://api.typebridge.test/api/v1' });
    expect(embedCsp).toContain("script-src 'self'");
    expect(embedCsp).not.toContain('wasm-unsafe-eval');
    expect(embedCsp).toContain("connect-src 'self'");
    expect(embedCsp).not.toContain('api.typebridge.test');
  });

  it('ignores commented/data scripts, recognizes data-src as inline, and normalizes CRLF', () => {
    const body = 'console.log(1);\nconsole.log(2);';
    const expectedHash = `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`;
    const html = [
      '<html><head><meta name="referrer" content="no-referrer" /></head><body>',
      '<!-- <script>alert(1)</script> -->',
      '<script type="application/json">{"a":1}</script>',
      '<script type="importmap">{}</script>',
      '<script src="/app.js"></script>',
      `<script data-src="x">${body.replace(/\n/g, '\r\n')}</script>`,
      '</body></html>',
    ].join('\n');
    const csp = buildReadingCsp(html, 'embed', {});
    expect(csp).toContain(`script-src 'self' ${expectedHash};`);
  });

  it('injects the CSP meta tag before the inline theme script and refuses duplicate tags', () => {
    const readHtml = readFileSync('read.html', 'utf8');
    const injected = injectReadingCsp(readHtml, 'read', {});
    const metaIndex = injected.indexOf('http-equiv="Content-Security-Policy"');
    const scriptIndex = injected.indexOf('<script>');
    expect(metaIndex).toBeGreaterThan(0);
    expect(metaIndex).toBeLessThan(scriptIndex);
    expect(() => injectReadingCsp(injected, 'read', {})).toThrow(/already present/);
    expect(() => injectReadingCsp('<html><body></body></html>', 'embed', {})).toThrow(/<head>/);
  });
});
