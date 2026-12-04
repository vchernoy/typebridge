import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { accountTestServer, testToken } from '../server/src/test-account-server';
import { openSettings } from './settings-helpers';

// Settings → Account (#435): sign in, set up encryption, lock and unlock. The real account API
// handler answers the test API host and a test endpoint hands out sign-in tokens, so the page
// talks to the same server code that is deployed.
const ORIGIN = 'http://127.0.0.1:4173';
const API_HOST = 'https://api.typebridge.test';
const SIGN_IN = 'https://signin.typebridge.test/token';
test.use({ serviceWorkers: 'block' });

async function serveAccount(context: BrowserContext, user = 'user_a') {
  const server = accountTestServer({ now: () => Date.now(), origin: ORIGIN });
  const requests: { method: string; url: string; body: string }[] = [];
  await context.route(`${API_HOST}/**`, async (route) => {
    const request = route.request();
    const body = request.postData() ?? '';
    requests.push({ method: request.method(), url: request.url(), body });
    const headers = Object.fromEntries(Object.entries(await request.allHeaders()).filter(([name]) => !name.startsWith(':')));
    const response = await server.fetch(request.url(), {
      method: request.method(),
      headers,
      body: body && request.method() !== 'GET' && request.method() !== 'OPTIONS' ? body : undefined,
    });
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  await context.route(SIGN_IN, async (route) => {
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': ORIGIN },
      body: JSON.stringify({ token: await testToken(user, Date.now(), { seconds: 3600, origin: ORIGIN }) }),
    });
  });
  return { server, requests };
}

const group = (page: Page) => page.locator('#settings-account');
const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name });

async function signIn(page: Page): Promise<void> {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await openSettings(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Not signed in.');
  await group(page).getByRole('button', { name: 'Sign in' }).click();
}

async function setUp(page: Page): Promise<string> {
  await group(page).getByRole('button', { name: 'Set up encryption…' }).click();
  const setUpDialog = dialog(page, 'Set up encryption');
  const code = await setUpDialog.getByRole('textbox', { name: 'Recovery code' }).inputValue();
  expect(code).toMatch(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
  await setUpDialog.getByRole('button', { name: 'I saved this code' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('Encryption is set up and unlocked on this page.');
  return code;
}

test('nothing reaches the account API until the person signs in', async ({ page, context }) => {
  const { requests } = await serveAccount(context);
  await page.goto('/editor.html');
  await openSettings(page);
  await expect(group(page)).toContainText('only what it cannot read');
  expect(requests).toEqual([]);
});

test('sets up encryption, locks, and unlocks with the recovery code', async ({ page, context }) => {
  const { server, requests } = await serveAccount(context);
  await signIn(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Signed in. Set up encryption before saving documents to your account.');

  // Cancelling set-up stores nothing.
  await group(page).getByRole('button', { name: 'Set up encryption…' }).click();
  await dialog(page, 'Set up encryption').getByRole('button', { name: 'Cancel' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('Encryption was not set up. Nothing was stored.');
  expect(await server.store.keys('user_a')).toEqual([]);

  const code = await setUp(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Unlocked on this page. Unlock methods: Recovery code.');
  // The server holds the key wrapped, never the recovery code.
  expect(requests.some((request) => request.body.includes(code) || request.body.includes(code.replace(/-/g, '')))).toBe(false);

  await group(page).getByRole('button', { name: 'Lock' }).click();
  await expect(group(page).locator('#account-summary')).toHaveText('Signed in. Encryption is locked on this page.');
  await group(page).getByRole('button', { name: 'Unlock with recovery code…' }).click();
  const unlockDialog = dialog(page, 'Unlock with recovery code');
  const field = unlockDialog.getByRole('textbox', { name: 'Recovery code' });
  await expect(field).toBeFocused();
  await field.fill('0000-0000-0000-0000-0000-0000-0000-0000');
  await field.press('Enter');
  await expect(unlockDialog.getByRole('alert')).toHaveText('That recovery code does not unlock this account.');
  await unlockDialog.getByRole('textbox', { name: 'Recovery code' }).fill(code.toLowerCase().replace(/-/g, ' '));
  await unlockDialog.getByRole('button', { name: 'Unlock' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('Unlocked on this page until you lock it or close the page.');

  // A reload forgets the key and the sign-in.
  await page.reload();
  await openSettings(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Not signed in.');
});

test('adds, uses and removes a passphrase, and replaces the recovery code', async ({ page, context }) => {
  await serveAccount(context);
  await signIn(page);
  const oldCode = await setUp(page);

  await group(page).getByRole('button', { name: 'Add a passphrase…' }).click();
  const add = dialog(page, 'Add a passphrase');
  await add.getByLabel('New passphrase').fill('short');
  await add.getByLabel('Repeat passphrase').fill('short');
  await add.getByRole('button', { name: 'Save passphrase' }).click();
  await expect(dialog(page, 'Add a passphrase').getByRole('alert')).toHaveText('Use at least 12 characters.');
  await dialog(page, 'Add a passphrase').getByLabel('New passphrase').fill('correct horse battery staple');
  await dialog(page, 'Add a passphrase').getByLabel('Repeat passphrase').fill('correct horse battery staple');
  await dialog(page, 'Add a passphrase').getByRole('button', { name: 'Save passphrase' }).click();
  await expect(group(page).locator('#account-summary')).toHaveText(/Unlock methods: (Recovery code, Passphrase|Passphrase, Recovery code)\./);

  await group(page).getByRole('button', { name: 'New recovery code…' }).click();
  const fresh = dialog(page, 'New recovery code');
  const newCode = await fresh.getByRole('textbox', { name: 'Recovery code' }).inputValue();
  expect(newCode).not.toBe(oldCode);
  await fresh.getByRole('button', { name: 'I saved this code' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('New recovery code saved. The old one no longer works.');

  await group(page).getByRole('button', { name: 'Lock' }).click();
  await group(page).getByRole('button', { name: 'Unlock with passphrase…' }).click();
  // A too-short passphrase is answered in the dialog, like a wrong one.
  await dialog(page, 'Unlock with passphrase').getByLabel('Passphrase').fill('short');
  await dialog(page, 'Unlock with passphrase').getByRole('button', { name: 'Unlock' }).click();
  await expect(dialog(page, 'Unlock with passphrase').getByRole('alert')).toHaveText('That passphrase does not unlock this account.');
  await dialog(page, 'Unlock with passphrase').getByLabel('Passphrase').fill('correct horse battery staple');
  await dialog(page, 'Unlock with passphrase').getByRole('button', { name: 'Unlock' }).click();
  await expect(group(page).locator('#account-summary')).toContainText('Unlocked on this page.');

  await group(page).getByRole('button', { name: 'Remove passphrase…' }).click();
  await dialog(page, 'Remove passphrase?').getByRole('button', { name: 'Remove' }).click();
  await expect(group(page).locator('#account-summary')).toHaveText('Unlocked on this page. Unlock methods: Recovery code.');

  await group(page).getByRole('button', { name: 'Sign out' }).click();
  await expect(group(page).locator('#account-summary')).toHaveText('Not signed in.');
});

test('a person who is not invited is told so', async ({ page, context }) => {
  await serveAccount(context, 'user_x');
  await signIn(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Signed in, but this account is not invited yet.');
});

test('the host page offers the account in its Settings', async ({ page, context }) => {
  await serveAccount(context);
  await page.goto('/');
  await page.locator('#settings-open').click();
  await expect(group(page).getByRole('button', { name: 'Sign in' })).toBeVisible();
  await group(page).getByRole('button', { name: 'Sign in' }).click();
  await expect(group(page).getByRole('button', { name: 'Set up encryption…' })).toBeVisible();
});
