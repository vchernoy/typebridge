import { expect, test } from '@playwright/test';
import { dialog, group, serveAccount, setUp } from './account-helpers';
import { openSettings } from './settings-helpers';

// The Clerk Sign in dialogs (#435), against a stand-in for Clerk: the test knob swaps Clerk's
// library for one that accepts one email and code, and the session token comes from the test
// server, so everything after sign-in is the real account flow.
test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __typebridgeTestClerk: { email: string; code: string } }).__typebridgeTestClerk = { email: 'me@example.com', code: '424242' };
  });
});

async function startSignIn(page: import('@playwright/test').Page) {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await openSettings(page);
  const signIn = group(page).getByRole('button', { name: 'Sign in' });
  await signIn.click();
  return signIn;
}

test('signs in with an emailed code, explaining an uninvited email and a wrong code', async ({ page, context }) => {
  await serveAccount(context);
  await startSignIn(page);

  const email = dialog(page, 'Sign in');
  const emailField = email.getByRole('textbox', { name: 'Email address' });
  await expect(emailField).toBeFocused();
  await emailField.fill('someone@example.com');
  await emailField.press('Enter');
  await expect(dialog(page, 'Sign in').getByRole('alert')).toHaveText('That email address is not invited yet.');

  await dialog(page, 'Sign in').getByRole('textbox', { name: 'Email address' }).fill('me@example.com');
  await dialog(page, 'Sign in').getByRole('button', { name: 'Send code' }).click();

  const code = dialog(page, 'Enter the code');
  await expect(code).toContainText('Enter the code we sent to me@example.com.');
  await expect(code.getByRole('textbox', { name: 'Code' })).toBeFocused();
  await code.getByRole('textbox', { name: 'Code' }).fill('111111');
  await code.getByRole('textbox', { name: 'Code' }).press('Enter');
  await expect(dialog(page, 'Enter the code').getByRole('alert')).toHaveText('That code is not right. Use the code from the latest email.');
  await dialog(page, 'Enter the code').getByRole('textbox', { name: 'Code' }).fill('424 242');
  await dialog(page, 'Enter the code').getByRole('button', { name: 'Sign in' }).click();

  await expect(group(page).locator('#account-summary')).toHaveText('Signed in. Set up encryption before saving documents to your account.');
  await setUp(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Unlocked on this page. Unlock methods: Recovery code.');
});

test('cancelling Sign in sends nothing and returns focus to Sign in', async ({ page, context }) => {
  const { requests } = await serveAccount(context);
  const signIn = await startSignIn(page);
  await dialog(page, 'Sign in').getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page, 'Sign in')).toBeHidden();
  await expect(group(page).locator('#account-status')).toHaveText('Sign-in did not finish. Try again.');
  await expect(group(page).locator('#account-summary')).toHaveText('Not signed in.');
  await expect(signIn).toBeFocused();
  expect(requests).toEqual([]);
});
