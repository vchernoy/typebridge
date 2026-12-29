import { createHash } from 'node:crypto';

export type ReadingCspPage = 'read' | 'embed' | 'short';

/** Extract the origin from an explicit build-time API or sign-in URL. */
function urlOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

/**
 * Decode Clerk's publishable key Frontend API host (e.g. `pk_live_...` -> `https://clerk.typebridge.net`).
 * Clerk publishable keys encode `<host>$` in standard base64 after `pk_live_` / `pk_test_`.
 */
export function clerkOriginFromPublishableKey(key: string): string | undefined {
  const match = /^pk_(?:live|test)_([A-Za-z0-9+/=_-]+)$/.exec(key.trim());
  if (!match) return undefined;
  try {
    const decoded = Buffer.from(match[1], 'base64url').toString('utf8');
    if (!decoded.endsWith('$')) return undefined;
    const host = decoded.slice(0, -1);
    if (!/^[a-z0-9.-]+$/i.test(host) || !host.includes('.')) return undefined;
    return new URL(`https://${host}`).origin;
  } catch {
    return undefined;
  }
}

/** External `connect-src` origins required by a given reading-family page for this build. */
export function readingCspOrigins(env: Readonly<Record<string, string | undefined>>, page: ReadingCspPage): string[] {
  if (page === 'embed') return [];
  const origins = new Set<string>();
  const shortOrigin = urlOrigin(env.VITE_SHORT_LINK_API);
  if (shortOrigin) origins.add(shortOrigin);
  if (page === 'read') {
    const accountOrigin = urlOrigin(env.VITE_ACCOUNT_API);
    if (accountOrigin) origins.add(accountOrigin);
    const signIn = env.VITE_ACCOUNT_SIGN_IN?.trim() ?? '';
    if (signIn.startsWith('clerk:')) {
      const clerkOrigin = clerkOriginFromPublishableKey(signIn.slice('clerk:'.length));
      if (clerkOrigin) origins.add(clerkOrigin);
    } else if (signIn.startsWith('test:')) {
      const testOrigin = urlOrigin(signIn.slice('test:'.length));
      if (testOrigin) origins.add(testOrigin);
    }
  }
  return [...origins].sort();
}

/** Compute SHA-256 CSP source hashes for every inline classic `<script>` block in `html`. */
function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  const scriptTag = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptTag.exec(html)) !== null) {
    const attrs = match[1];
    const body = match[2];
    if (/\bsrc\s*=/i.test(attrs)) continue;
    if (!body.length) continue;
    const digest = createHash('sha256').update(body, 'utf8').digest('base64');
    hashes.push(`'sha256-${digest}'`);
  }
  return hashes;
}

/**
 * Build the `<meta http-equiv="Content-Security-Policy">` value for `read.html`, `embed.html`,
 * or `s/index.html` (#677). `frame-ancestors` is omitted because browsers ignore it in meta tags.
 */
export function buildReadingCsp(
  html: string,
  page: ReadingCspPage,
  env: Readonly<Record<string, string | undefined>> = {},
): string {
  const scriptSources = ["'self'"];
  // Only read.html creates compact share links using brotli-wasm; embed and short links decode in JS.
  if (page === 'read') scriptSources.push("'wasm-unsafe-eval'");
  scriptSources.push(...inlineScriptHashes(html));

  const origins = readingCspOrigins(env, page);
  // Keep 'self' on embed.html too so Vite's modulepreload polyfill works if needed; external hosts remain blocked.
  const connectSources = ["'self'", ...origins];

  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(' ')}`,
    // KaTeX and ActiveMD charts/plots emit inline style attributes; scripts remain strictly hashed.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    `connect-src ${connectSources.join(' ')}`,
    "worker-src 'self'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-src 'none'",
  ].join('; ');
}

/** Inject the computed CSP `<meta>` tag before any inline script or Vite-injected asset in `<head>`. */
export function injectReadingCsp(
  html: string,
  page: ReadingCspPage,
  env: Readonly<Record<string, string | undefined>> = {},
): string {
  if (/http-equiv\s*=\s*["']?content-security-policy/i.test(html)) {
    throw new Error(`CSP meta tag already present in ${page} HTML`);
  }
  const content = buildReadingCsp(html, page, env);
  const tag = `<meta http-equiv="Content-Security-Policy" content="${content}" />`;
  const referrerMeta = /(<meta\s+name=["']referrer["'][^>]*\/?>)/i;
  if (referrerMeta.test(html)) {
    return html.replace(referrerMeta, `$1\n    ${tag}`);
  }
  const headOpen = /(<head\b[^>]*>)/i;
  if (!headOpen.test(html)) {
    throw new Error(`Cannot locate <head> in ${page} HTML for CSP injection`);
  }
  return html.replace(headOpen, `$1\n    ${tag}`);
}
