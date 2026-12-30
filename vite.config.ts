import { defineConfig, defaultClientConditions, type Plugin } from 'vite';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { eagerChunkAssets } from './src/build/offline-chunks.ts';
import { injectLiveEarlyEntry } from './src/build/live-entry.ts';
import { injectPageCsp, type CspPage } from './src/build/page-csp.ts';

const BASE = '/';
// Explicit process opt-in only; the default Pages build cannot launch Live Share.
const LIVE_SHARE = process.env.VITE_LIVE_SHARE === '1';
const LIVE_ENTRY = '/src/view/live-production-entry.ts';

function liveEntry(): Plugin {
  return { name: 'typebridge-live-entry', enforce: 'post', transformIndexHtml: {
    order: 'post', handler(html, context) {
      if (context.path !== '/editor.html') return html;
      const bundle = context.bundle;
      if (!bundle) return injectLiveEarlyEntry(html, LIVE_ENTRY);
      const entry = Object.values(bundle).find(chunk => chunk.type === 'chunk' && chunk.isEntry && chunk.facadeModuleId?.endsWith(LIVE_ENTRY));
      if (!entry) throw new Error('Missing bundled Live Share launcher');
      return injectLiveEarlyEntry(html, BASE + entry.fileName);
    },
  } };
}
/** The offline interactive-HTML viewer template (#386), built by scripts/build-standalone.mjs. */
const STANDALONE_TEMPLATE = 'standalone-template.html';
/** Licenses of the code inside the Preview Worker. */
const RENDER_WORKER_NOTICES = 'render-worker-notices.txt';

/**
 * Publish the prebuilt standalone viewer template with the app, so Documents → Export as
 * interactive HTML can fill it in the browser. `npm run build` builds it first.
 */
function standaloneTemplate(): Plugin {
  return {
    name: 'typebridge-standalone-template',
    // `npm run dev` serves the template too, once `npm run build:standalone-viewer` has built it.
    configureServer(server) {
      server.middlewares.use('/' + STANDALONE_TEMPLATE, (_request, response) => {
        void readFile('dist-standalone/viewer-template.html', 'utf8').then(source => {
          response.setHeader('Content-Type', 'text/html; charset=utf-8');
          response.end(source);
        }, () => {
          response.statusCode = 404;
          response.end('Run `npm run build:standalone-viewer` to build the export template for the dev server.');
        });
      });
    },
    async generateBundle() {
      let source: string;
      try {
        source = await readFile('dist-standalone/viewer-template.html', 'utf8');
      } catch {
        throw new Error('Missing dist-standalone/viewer-template.html: run `npm run build`, which builds the standalone template first.');
      }
      this.emitFile({ type: 'asset', fileName: STANDALONE_TEMPLATE, source });
    },
  };
}

/**
 * The two-window test page (#175) is for Playwright only: the preview server that e2e uses serves
 * it from e2e/fixtures, so it never lands in dist, on the site or in the offline cache.
 */
function windowIdentityHarness(): Plugin {
  const page = 'window-identity-harness.html';
  return {
    name: 'typebridge-window-identity-harness',
    configurePreviewServer(server) {
      server.middlewares.use('/' + page, (_request, response) => {
        void readFile(join('e2e/fixtures', page), 'utf8').then(
          source => {
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            response.end(source);
          },
          () => {
            response.statusCode = 404;
            response.end(`Missing e2e/fixtures/${page}`);
          },
        );
      });
    },
  };
}

/** The Preview Worker is one prebuilt file with its dependencies inside; ActiveMD asks sites to publish its licenses. */
function renderWorkerNotices(): Plugin {
  return {
    name: 'typebridge-render-worker-notices',
    apply: 'build',
    async generateBundle() {
      const file = fileURLToPath(import.meta.resolve('@vchernoy/active-runtime/render/worker-notices.txt'));
      this.emitFile({ type: 'asset', fileName: RENDER_WORKER_NOTICES, source: await readFile(file, 'utf8') });
    },
  };
}

function offlineServiceWorker(): Plugin {
  let lazyAssets = new Set<string>();
  return {
    enforce: 'post',
    name: 'typebridge-offline',
    apply: 'build',
    generateBundle(options, bundle) {
      void options;
      const visit = (file: string, found: Set<string>, dynamic: boolean): void => {
        if (found.has(file)) return;
        found.add(file);
        const chunk = bundle[file];
        if (!chunk || chunk.type !== 'chunk') return;
        const metadata = chunk as typeof chunk & { viteMetadata?: { importedCss?: Set<string>; importedAssets?: Set<string> } };
        for (const css of metadata.viteMetadata?.importedCss ?? []) found.add(css);
        for (const asset of metadata.viteMetadata?.importedAssets ?? []) found.add(asset);
        for (const imported of chunk.imports) visit(imported, found, dynamic);
        if (dynamic) for (const imported of chunk.dynamicImports) visit(imported, found, true);
      };
      const shell = new Set<string>();
      const renderer = new Set<string>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        if (chunk.isEntry) visit(chunk.fileName, shell, false);
        if (chunk.facadeModuleId?.endsWith('/src/view/active-renderer.ts')) visit(chunk.fileName, renderer, true);
        // The brotli encoder for compact share links (#421) is about 1 MB of WebAssembly: cache
        // it when someone first creates a link, not at install. The decoder stays precached.
        if (chunk.facadeModuleId?.endsWith('/src/editor/share-brotli-encode.ts')) visit(chunk.fileName, renderer, true);
        // The Clerk library (#435) is about 330 KB compressed and needed only by people who sign in.
        if (chunk.facadeModuleId?.includes('/node_modules/@clerk/clerk-js/')) visit(chunk.fileName, renderer, true);
      }
      for (const file of Object.keys(bundle)) if (file.endsWith('.wasm')) renderer.add(file);
      // Every default-precached UI chunk needs its static imports offline, not only the entries.
      const eager = eagerChunkAssets(Object.values(bundle).filter(chunk => chunk.type === 'chunk').map(chunk => {
        const metadata = chunk as typeof chunk & { viteMetadata?: { importedCss?: Set<string>; importedAssets?: Set<string> } };
        return { fileName: chunk.fileName, imports: chunk.imports,
          assets: [...(metadata.viteMetadata?.importedCss ?? []), ...(metadata.viteMetadata?.importedAssets ?? [])] };
      }), renderer, shell);
      // Shared eager dependencies stay eager; renderer-only modules and CSS load on demand.
      lazyAssets = new Set([...renderer].filter(file => !eager.has(file)));
      // The export template is large and needed only when exporting: cache it on first use.
      if (bundle[STANDALONE_TEMPLATE]) lazyAssets.add(STANDALONE_TEMPLATE);
      lazyAssets.add(RENDER_WORKER_NOTICES);
    },
    async closeBundle() {
      const root = 'dist';
      const assets: string[] = [];
      async function visit(dir: string): Promise<void> {
        for (const item of await readdir(dir, { withFileTypes: true })) {
          const full = join(dir, item.name);
          if (item.isDirectory()) await visit(full);
          else if (item.isFile() && !item.name.endsWith('.map') && item.name !== 'sw.js') {
            assets.push(BASE + relative(root, full).replaceAll('\\', '/'));
          }
        }
      }
      await visit(root);
      assets.sort();
      // Module Workers are emitted outside Rollup's main bundle. Like the preview
      // renderer, cache them when first used, not for plain-text-only visitors.
      for (const path of assets) if (/\/render-worker-[^/]+\.js$/.test(path)) lazyAssets.add(path.slice(BASE.length));
      const hash = createHash('sha256');
      for (const path of assets) {
        hash.update(path);
        hash.update(await readFile(join(root, path.slice(BASE.length))));
      }
      const version = hash.digest('hex').slice(0, 16);
      const worker = `const CACHE = 'typebridge-${version}';
const ASSETS = ${JSON.stringify(assets.filter(path => !lazyAssets.has(path.slice(BASE.length))))};
const LAZY = new Set(${JSON.stringify([...lazyAssets].map(file => BASE + file))});
const HOME = ${JSON.stringify(BASE)};
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)));
});
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('typebridge-') && key !== CACHE).map(key => caches.delete(key)))),
    self.clients.claim()
  ]));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  const url = new URL(request.url);
  if (!url.pathname.startsWith(HOME)) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(CACHE);
      // \`/\` is the multi-window host; editor windows and the comparison popup use editor.html.
      const path = url.pathname;
      if (path.endsWith('/editor.html') || path.endsWith('/editor')) {
        return (await cache.match(HOME + 'editor.html')) || Response.error();
      }
      if (path.endsWith('/embed.html') || path.endsWith('/embed')) {
        return (await cache.match(HOME + 'embed.html')) || Response.error();
      }
      if (path.endsWith('/read.html') || path.endsWith('/read')) {
        return (await cache.match(HOME + 'read.html')) || Response.error();
      }
      if (path === HOME + 's/' || path === HOME + 's/index.html') {
        return (await cache.match(HOME + 's/index.html')) || Response.error();
      }
      return (await cache.match(HOME + 'index.html')) || Response.error();
    }));
    return;
  }
  event.respondWith(caches.open(CACHE).then(async cache => {
    // Runtime module requests can carry Origin and the server can Vary on it.
    // Keep that request identity for on-demand entries; shell entries were added by URL.
    const cached = await cache.match(LAZY.has(url.pathname) ? request : url.href);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && LAZY.has(url.pathname)) {
      try { await cache.put(request, response.clone()); } catch { /* Rendering still works if the optional asset cache is full. */ }
    }
    return response;
  }));
});`;
      await writeFile(join(root, 'sw.js'), worker);
    },
  };
}

const CSP_PAGES: Readonly<Record<string, CspPage>> = {
  '/index.html': 'host',
  '/host.html': 'redirect',
  '/editor.html': 'editor',
  '/migrate.html': 'migrate',
  '/read.html': 'read',
  '/embed.html': 'embed',
  '/s/index.html': 'short',
};

/** Inject a build-time `<meta http-equiv="Content-Security-Policy">` into every page (#677, #767). */
function pageCsp(): Plugin {
  let env: Readonly<Record<string, string | undefined>> = process.env;
  return {
    name: 'typebridge-page-csp',
    enforce: 'post',
    configResolved(config) {
      env = { ...process.env, ...config.env };
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, context) {
        if (!context.bundle) return html;
        const page = CSP_PAGES[context.path];
        if (!page) throw new Error(`No Content-Security-Policy is defined for ${context.path}`);
        return injectPageCsp(html, page, env);
      },
    },
  };
}

export default defineConfig({
  base: BASE,
  define: { 'import.meta.env.VITE_LIVE_SHARE': JSON.stringify(LIVE_SHARE ? '1' : '0') },
  // The Markdown parser's named-character decoder has a DOM-free worker export.
  // Apply this condition in dev (dependency optimization) and build.
  resolve: { conditions: ['worker', ...defaultClientConditions] },
  plugins: [standaloneTemplate(), windowIdentityHarness(), renderWorkerNotices(), ...(LIVE_SHARE ? [liveEntry()] : []), pageCsp(), offlineServiceWorker()],
  build: {
    rollupOptions: {
      ...(LIVE_SHARE ? { preserveEntrySignatures: 'strict' as const } : {}),
      input: {
        // `/` is the multi-window host; each window (and the comparison popup) is editor.html.
        main: 'index.html',
        editor: 'editor.html',
        ...(LIVE_SHARE ? { liveShare: LIVE_ENTRY.slice(1) } : {}),
        host: 'host.html',
        // Share links (#39): `/#doc=…` forwards here.
        read: 'read.html',
        embed: 'embed.html',
        // Moving documents from the old address (#426).
        migrate: 'migrate.html',
        // Short links (#425): /s/#<id>.<key>.
        short: 's/index.html',
      },
    },
  },
});
