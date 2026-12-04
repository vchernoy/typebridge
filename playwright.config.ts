import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    // Existing specs start from a returning visitor; e2e/welcome.spec.ts opts back into the
    // first-run welcome (#390) with an empty storage state.
    storageState: {
      cookies: [],
      origins: [{ origin: 'http://127.0.0.1:4173', localStorage: [{ name: 'typebridge.welcomeSeen.v1', value: '1' }] }],
    },
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: {
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173/',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    // Short links (#425) and accounts (#435): e2e builds point at a test API and a test sign-in
    // endpoint that specs answer with page routes. The Pages artifact is built without them.
    env: {
      VITE_SHORT_LINK_API: 'https://api.typebridge.test/api/v1',
      VITE_ACCOUNT_API: 'https://api.typebridge.test/api/v1',
      VITE_ACCOUNT_SIGN_IN: 'test:https://signin.typebridge.test/token',
    },
  },
});
