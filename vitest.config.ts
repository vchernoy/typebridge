import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['tests/**/*.test.ts', 'src/**/*.test.ts', 'server/**/*.test.ts'] },
  // The browser build of the brotli encoder fetches its WebAssembly by URL; Node loads it directly.
  resolve: { alias: { 'brotli-wasm': fileURLToPath(new URL('./node_modules/brotli-wasm/index.node.js', import.meta.url)) } },
});
