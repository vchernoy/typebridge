import { expect, type BrowserContext, type Page } from '@playwright/test';
import { accountTestServer, testToken } from '../server/src/test-account-server';
import { openSettings } from './settings-helpers';

// Account specs (#435): the real account API handler answers the test API host and a test
// endpoint hands out sign-in tokens, so pages talk to the same server code that is deployed.
// Specs using these run with `test.use({ serviceWorkers: 'block' })`, like other routed specs.
export const ORIGIN = 'http://127.0.0.1:4173';
const API_HOST = 'https://api.typebridge.test';
const SIGN_IN = 'https://signin.typebridge.test/token';

export type AccountServer = ReturnType<typeof accountTestServer>;

/** Routes the account API and sign-in for `context`; pass `server` to share one between contexts (devices). */
export async function serveAccount(context: BrowserContext, user = 'user_a', origin = ORIGIN, server: AccountServer = accountTestServer({ now: () => Date.now(), origin })) {
  const requests: { method: string; url: string; body: string }[] = [];
  await context.route(`${API_HOST}/**`, async (route) => {
    const request = route.request();
    const body = request.postData() ?? '';
    requests.push({ method: request.method(), url: request.url(), body });
    const headers = Object.fromEntries(Object.entries(await request.allHeaders()).filter(([name]) => !name.startsWith(':')));
    // Bytes, not text: short-link uploads (#425) are binary.
    const bytes = request.postDataBuffer();
    const response = await server.fetch(request.url(), {
      method: request.method(),
      headers,
      body: bytes && bytes.length > 0 && request.method() !== 'GET' && request.method() !== 'OPTIONS' ? new Uint8Array(bytes) : undefined,
    });
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  await context.route(SIGN_IN, async (route) => {
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': origin },
      body: JSON.stringify({ token: await testToken(user, Date.now(), { seconds: 3600, origin }) }),
    });
  });
  return { server, requests };
}

export const group = (page: Page) => page.locator('#settings-account');
export const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name });

export async function signIn(page: Page, url = '/editor.html'): Promise<void> {
  await page.goto(url);
  if (url.includes('editor.html')) await expect(page.locator('#editor')).toBeEnabled();
  await openSettings(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Not signed in.');
  await group(page).getByRole('button', { name: 'Sign in' }).click();
}

export async function setUp(page: Page): Promise<string> {
  await group(page).getByRole('button', { name: 'Set up encryption…' }).click();
  const setUpDialog = dialog(page, 'Set up encryption');
  const code = await setUpDialog.getByRole('textbox', { name: 'Recovery code' }).inputValue();
  expect(code).toMatch(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
  await setUpDialog.getByRole('button', { name: 'I saved this code' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('Encryption is set up and unlocked on this page.');
  return code;
}

export async function unlockWithCode(page: Page, code: string): Promise<void> {
  await group(page).getByRole('button', { name: 'Unlock with recovery code…' }).click();
  await dialog(page, 'Unlock with recovery code').getByRole('textbox', { name: 'Recovery code' }).fill(code);
  await dialog(page, 'Unlock with recovery code').getByRole('button', { name: 'Unlock' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('Unlocked on this page until you lock it, close the page, or do not use your account for an hour.');
}
