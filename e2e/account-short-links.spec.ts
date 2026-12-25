import { expect, test } from '@playwright/test';
import { accountTestServer } from '../server/src/test-account-server';
import type { MemoryStore } from '../server/src/store';
import { encodeSharePayload } from '../src/editor/share-link';
import { dialog, group, ORIGIN, serveAccount, signIn } from './account-helpers';
import { closeSettings, fillHostEditor, openSettings } from './settings-helpers';

// Short links with the account's plan (#435): an owner who is signed in may choose Never
// without an owner key. Authorization goes only with an expiry beyond the free ones.
test.use({ serviceWorkers: 'block' });

const share = (page: import('@playwright/test').Page) => page.getByRole('dialog', { name: 'Share link', exact: true });

async function openShortLinks(page: import('@playwright/test').Page): Promise<void> {
  await page.locator('#editor').fill('privet mir');
  await page.locator('#share-open').click();
  await expect(share(page).getByRole('button', { name: 'Copy link' })).toBeEnabled();
  await page.locator('#share-short-toggle').click();
}

test('a signed-in owner gets Never without an owner key; free links stay anonymous', async ({ page, context }) => {
  const server = accountTestServer({ now: () => Date.now(), origin: ORIGIN, env: { ACCOUNT_UNLIMITED_USERS: 'user_owner' } });
  const { requests } = await serveAccount(context, 'user_owner', ORIGIN, server);
  const authorization: (string | undefined)[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/v1/s?')) authorization.push(request.headers().authorization);
  });

  // Not signed in: only the free expiries, and nothing asked of the API.
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await openShortLinks(page);
  await expect(page.locator('#share-short-expiry option')).toHaveText(['1 day', '3 days', '7 days']);
  expect(requests).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(share(page)).toHaveCount(0);

  await signIn(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Signed in. Set up encryption before saving documents to your account.');
  await closeSettings(page);
  await openShortLinks(page);
  await expect(page.locator('#share-short-expiry option')).toHaveText(['1 day', '3 days', '7 days', 'Never']);

  await page.locator('#share-short-expiry').selectOption('7');
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready. Expires');
  await page.locator('#share-short-expiry').selectOption('never');
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready. Never expires.');

  const uploads = requests.filter((request) => request.method === 'POST' && request.url.includes('/api/v1/s?'));
  expect(uploads.map((request) => new URL(request.url).searchParams.get('expires'))).toEqual(['7', 'never']);
  expect(authorization).toEqual([undefined, expect.stringMatching(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/)]);
  const rows = [...(server.deps.store as MemoryStore).rows.values()];
  expect(rows.map((row) => row.meta.ownerId)).toEqual([null, 'owner']);
});

test('a session token that cannot be had uploads nothing and lets the person try again', async ({ page, context }) => {
  const server = accountTestServer({ now: () => Date.now(), origin: ORIGIN, env: { ACCOUNT_UNLIMITED_USERS: 'user_owner' } });
  const { requests } = await serveAccount(context, 'user_owner', ORIGIN, server);
  await signIn(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Signed in. Set up encryption before saving documents to your account.');
  await closeSettings(page);
  // As when the sign-in service cannot refresh the token (offline).
  await page.evaluate(() => {
    const host = window as unknown as { __typebridgeShortLinkAccount: () => { expiries: () => Promise<unknown>; token: () => Promise<string | null> } };
    const real = host.__typebridgeShortLinkAccount();
    host.__typebridgeShortLinkAccount = () => ({ expiries: () => real.expiries(), token: () => Promise.reject(new Error('offline')) });
  });
  await openShortLinks(page);
  await page.locator('#share-short-expiry').selectOption('never');
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toHaveText('Your sign-in has ended. Sign in again in Settings → Account, or choose a shorter expiry.');
  await expect(page.locator('#share-short-create')).toBeEnabled();
  expect(requests.filter((request) => request.method === 'POST')).toEqual([]);
});

test('a link the dialog moved on from while its token was fetched is never uploaded', async ({ page, context }) => {
  const server = accountTestServer({ now: () => Date.now(), origin: ORIGIN, env: { ACCOUNT_UNLIMITED_USERS: 'user_owner' } });
  const { requests } = await serveAccount(context, 'user_owner', ORIGIN, server);
  await signIn(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Signed in. Set up encryption before saving documents to your account.');
  await closeSettings(page);
  // Hold the token until the test releases it, as a slow token refresh would.
  await page.evaluate(() => {
    const host = window as unknown as {
      __typebridgeShortLinkAccount: () => { expiries: () => Promise<unknown>; token: () => Promise<string | null> };
      releaseToken?: () => void;
    };
    const real = host.__typebridgeShortLinkAccount();
    host.__typebridgeShortLinkAccount = () => ({
      expiries: () => real.expiries(),
      token: () => new Promise((resolve) => (host.releaseToken = () => void real.token().then(resolve))),
    });
  });
  await openShortLinks(page);
  await page.locator('#share-short-expiry').selectOption('never');
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toHaveText('Uploading encrypted copy…');
  await page.keyboard.press('Escape');
  await expect(share(page)).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { releaseToken: () => void }).releaseToken());
  // Give a stray upload time to be sent, then check that none was.
  await page.waitForTimeout(500);
  expect(requests.filter((request) => request.method === 'POST')).toEqual([]);
  expect((server.deps.store as MemoryStore).rows.size).toBe(0);
});

test('a signed-in user on the free plan sees only the free expiries', async ({ page, context }) => {
  await serveAccount(context, 'user_a');
  await signIn(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Signed in. Set up encryption before saving documents to your account.');
  await closeSettings(page);
  await openShortLinks(page);
  await expect(page.locator('#share-short-expiry option')).toHaveText(['1 day', '3 days', '7 days']);
});

test('editor windows on the host page use the host account for Never', async ({ page, context }) => {
  const server = accountTestServer({ now: () => Date.now(), origin: ORIGIN, env: { ACCOUNT_UNLIMITED_USERS: 'user_owner' } });
  await serveAccount(context, 'user_owner', ORIGIN, server);
  await page.goto('/');
  await openSettings(page);
  await group(page).getByRole('button', { name: 'Sign in' }).click();
  await expect(group(page).locator('#account-summary')).toHaveText('Signed in. Set up encryption before saving documents to your account.');
  await closeSettings(page);
  const frame = page.frameLocator('iframe').first();
  await expect(frame.locator('#editor')).toBeEnabled();
  await fillHostEditor(frame, 'Из окна');
  await frame.locator('#share-open').click();
  await frame.locator('#share-short-toggle').click();
  await expect(frame.locator('#share-short-expiry option')).toHaveText(['1 day', '3 days', '7 days', 'Never']);
  await frame.locator('#share-short-expiry').selectOption('never');
  await frame.locator('#share-short-create').click();
  await expect(frame.locator('#share-short-status')).toContainText('Short link ready. Never expires.');
  expect([...(server.deps.store as MemoryStore).rows.values()].map((row) => row.meta.ownerId)).toEqual(['owner']);
});

test('the reading page offers sign-in for the plan\'s expiries and contacts nothing before it', async ({ page, context }) => {
  const server = accountTestServer({ now: () => Date.now(), origin: ORIGIN, env: { ACCOUNT_UNLIMITED_USERS: 'user_owner' } });
  const { requests } = await serveAccount(context, 'user_owner', ORIGIN, server);
  await page.addInitScript(() => {
    Object.assign(window, { __typebridgeTestClerk: { email: 'me@example.com', code: '424242' } });
  });
  const signInRequests: string[] = [];
  page.on('request', (request) => { if (request.url().startsWith('https://signin.typebridge.test/')) signInRequests.push(request.url()); });
  const made = await encodeSharePayload({ title: 'Reader', text: 'privet', format: 'plain', view: 'source', edit: false });
  if (!made.ok) throw new Error('Could not make test link');
  await page.goto('/read.html#doc=' + made.payload);
  await page.locator('#read-share').click();
  await page.locator('#share-short-toggle').click();
  await expect(page.locator('#share-short-expiry option')).toHaveText(['1 day', '3 days', '7 days']);
  const signInButton = share(page).getByRole('button', { name: 'Sign in for longer links' });
  await expect(signInButton).toBeVisible();
  const preview = share(page).getByLabel('Show title in link previews');
  await expect(preview).toBeHidden();
  expect(requests).toEqual([]);
  expect(signInRequests).toEqual([]);

  await signInButton.click();
  const email = dialog(page, 'Sign in');
  await expect(share(page)).toBeHidden();
  await email.getByRole('button', { name: 'Cancel' }).click();
  await expect(share(page)).toBeVisible();
  await expect(signInButton).toBeFocused();
  await expect(share(page).locator('.share-short-sign-in-status')).toHaveText('Sign-in did not finish.');
  expect(requests).toEqual([]);
  expect(signInRequests).toEqual([]);

  await signInButton.click();
  await email.getByRole('textbox', { name: 'Email address' }).fill('me@example.com');
  await email.getByRole('button', { name: 'Send code' }).click();
  const code = dialog(page, 'Enter the code');
  await code.getByRole('textbox', { name: 'Code' }).fill('424242');
  await code.getByRole('button', { name: 'Sign in' }).click();
  await expect(share(page)).toBeVisible();
  await expect(page.locator('#share-short-expiry option')).toHaveText(['1 day', '3 days', '7 days', 'Never']);
  await expect(signInButton).toBeHidden();
  await expect(preview).toBeVisible();
  await expect(preview).not.toBeChecked();
  await expect(page.locator('#share-short-status')).toHaveText('Signed in. Your plan’s expiries are now in the list.');
  await page.locator('#share-short-expiry').selectOption('never');
  await page.locator('#share-short-create').click();
  await expect(page.locator('#share-short-status')).toContainText('Short link ready. Never expires.');
  const rows = [...(server.deps.store as MemoryStore).rows.values()];
  expect(rows.map((row) => row.meta.ownerId)).toEqual(['owner']);
});

test('the reading page ends a sign-in that the account refuses and says so (#642)', async ({ page, context }) => {
  await serveAccount(context);
  await context.route('https://api.typebridge.test/api/v1/account/**', (route) =>
    route.fulfill({ status: 401, headers: { 'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Headers': 'authorization', 'Content-Type': 'application/json' }, body: '{"error":"unauthorized"}' }),
  );
  await page.addInitScript(() => {
    Object.assign(window, { __typebridgeTestClerk: { email: 'me@example.com', code: '424242' } });
  });
  const made = await encodeSharePayload({ title: 'Reader', text: 'privet', format: 'plain', view: 'source', edit: false });
  if (!made.ok) throw new Error('Could not make test link');
  await page.goto('/read.html#doc=' + made.payload);
  await page.locator('#read-share').click();
  await page.locator('#share-short-toggle').click();
  const signInButton = share(page).getByRole('button', { name: 'Sign in for longer links' });
  const signInWithCode = async () => {
    await signInButton.click();
    await dialog(page, 'Sign in').getByRole('textbox', { name: 'Email address' }).fill('me@example.com');
    await dialog(page, 'Sign in').getByRole('button', { name: 'Send code' }).click();
    await dialog(page, 'Enter the code').getByRole('textbox', { name: 'Code' }).fill('424242');
    await dialog(page, 'Enter the code').getByRole('button', { name: 'Sign in' }).click();
    await expect(share(page)).toBeVisible();
  };

  await signInWithCode();
  await expect(share(page).locator('.share-short-sign-in-status')).toHaveText('Your sign-in expired. Sign in again.');
  await expect(signInButton).toBeFocused();
  // The refused session was ended, so signing in again asks for the email and code.
  await signInWithCode();
  await expect(share(page).locator('.share-short-sign-in-status')).toHaveText('Your sign-in expired. Sign in again.');
});
