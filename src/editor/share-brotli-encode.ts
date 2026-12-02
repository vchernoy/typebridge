/**
 * Brotli encoding for `3.` share links (#421), loaded only when a link is created. The encoder is
 * WebAssembly (brotli-wasm 3.0.1, about 500 KB gzipped); the service worker caches it on first
 * use instead of at install. Quality 11 with a text hint: links are small, so the slowest,
 * densest setting still takes milliseconds.
 */
export async function brotliCompress(bytes: Uint8Array): Promise<Uint8Array> {
  const loaded = await import('brotli-wasm');
  // Browsers get a promise of the module; Node (tests) gets the module with a promise default.
  const api = await (loaded.default ?? loaded);
  return api.compress(bytes, { quality: 11 });
}
