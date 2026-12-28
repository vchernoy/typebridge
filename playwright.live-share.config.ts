import { defineConfig } from '@playwright/test';

if (!process.env.LIVE_SHARE_MINIFLARE_PREFIX) {
  throw new Error('Set LIVE_SHARE_MINIFLARE_PREFIX to the isolated pinned Miniflare installation');
}

export default defineConfig({
  testDir: './e2e',
  // This file is deliberately not named *.spec.ts: the production-build
  // Playwright config never runs it against production or its routed account mocks.
  testMatch: '**/live-share.acceptance.ts',
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  timeout: 240_000,
  globalTimeout: 360_000,
  reporter: 'list',
  outputDir: 'test-results/live-share-only',
  use: {
    // Use real window dimensions. Desktop device descriptors inject a
    // deviceScaleFactor, which Playwright rejects with viewport: null.
    // No mobile/device emulation: the headed Xvfb windows are resized via CDP.
    browserName: 'chromium',
    viewport: null,
    baseURL: 'http://127.0.0.1:4179',
    headless: false,
    serviceWorkers: 'block',
    actionTimeout: 15_000,
    navigationTimeout: 25_000,
    // Actual generated synthetic capability/recovery strings are used. Even
    // synthetic secrets should not be copied into trace/video/HAR artifacts.
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  webServer: {
    command: 'node scripts/serve-live-share-local.mjs "$LIVE_SHARE_MINIFLARE_PREFIX" --port=4179',
    url: 'http://127.0.0.1:4179/editor.html',
    reuseExistingServer: false,
    timeout: 90_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
  },
});
