import { expect, test, type Page } from '@playwright/test';
import { dialog, ORIGIN, serveAccount, setUp, signIn, unlockWithCode } from './account-helpers';
import { accountTestServer } from '../server/src/test-account-server';
import { closeSettings, documentAction, fillHostEditor, openSettings } from './settings-helpers';

// Documents → Save to account / Open from account… (#435): one document at a time, encrypted in
// the browser, with a conflict choice when another device saved first.
test.use({ serviceWorkers: 'block' });

const status = (page: Page) => page.locator('#status-line');

async function write(page: Page, title: string, text: string): Promise<void> {
  await page.locator('#draft-title').fill(title);
  await page.locator('#editor').fill(text);
}

test('saves to the account, opens on another device, and asks before replacing a newer copy', async ({ browser }) => {
  const server = accountTestServer({ now: () => Date.now(), origin: ORIGIN });
  const laptopContext = await browser.newContext();
  const phoneContext = await browser.newContext();
  const { requests } = await serveAccount(laptopContext, 'user_a', ORIGIN, server);
  await serveAccount(phoneContext, 'user_a', ORIGIN, server);
  const laptop = await laptopContext.newPage();
  const phone = await phoneContext.newPage();

  await signIn(laptop);
  const code = await setUp(laptop);
  await closeSettings(laptop);
  await write(laptop, 'Заметки', 'Секретный текст');
  await documentAction(laptop, '#account-save');
  await expect(status(laptop)).toContainText('Saved to your account, encrypted.');
  // Only ciphertext left the browser.
  const put = requests.find((request) => request.method === 'PUT' && request.url.includes('/account/docs/'));
  expect(put?.body).toBeTruthy();
  expect(put!.body).not.toContain('Секретный');
  expect(put!.body).not.toContain('Заметки');

  // Another device opens a copy.
  await signIn(phone);
  await unlockWithCode(phone, code);
  await closeSettings(phone);
  await documentAction(phone, '#account-open');
  const chooser = dialog(phone, 'Open from account');
  await chooser.getByRole('button', { name: /Заметки/ }).click();
  await expect(status(phone)).toContainText('Opened a copy of “Заметки” from your account.');
  await expect(phone.locator('#editor')).toHaveValue('Секретный текст');
  await expect(phone.locator('#draft-title')).toHaveValue('Заметки');

  // The phone saves on top of the revision it opened.
  await phone.locator('#editor').fill('Изменено на телефоне');
  await documentAction(phone, '#account-save');
  await expect(status(phone)).toContainText('Saved to your account, encrypted.');

  // The laptop's next save is from an older revision: it asks first.
  await laptop.locator('#editor').fill('Изменено на ноутбуке');
  await documentAction(laptop, '#account-save');
  await dialog(laptop, 'Account copy changed').getByRole('button', { name: 'Cancel' }).click();
  await expect(status(laptop)).toContainText('Not saved to your account.');
  await documentAction(laptop, '#account-save');
  await dialog(laptop, 'Account copy changed').getByRole('button', { name: 'Replace account copy' }).click();
  await expect(status(laptop)).toContainText('Saved to your account, encrypted.');

  await documentAction(phone, '#account-open');
  await dialog(phone, 'Open from account').getByRole('button', { name: /Заметки/ }).click();
  await expect(phone.locator('#editor')).toHaveValue('Изменено на ноутбуке');
  await laptopContext.close();
  await phoneContext.close();
});

test('asks to sign in and unlock first', async ({ page, context }) => {
  const { requests } = await serveAccount(context);
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Sign in and unlock your account in Settings → Account first.');
  await expect(page.locator('#settings-panel')).toBeVisible();
  await expect(page.locator('#settings-account-title')).toBeFocused();
  expect(requests).toEqual([]);
});

test('editor windows on the host page use the host account', async ({ page, context }) => {
  await serveAccount(context);
  await page.goto('/');
  await openSettings(page);
  await page.locator('#settings-account').getByRole('button', { name: 'Sign in' }).click();
  await setUp(page);
  await closeSettings(page);
  const frame = page.frameLocator('iframe').first();
  await expect(frame.locator('#editor')).toBeEnabled();
  await fillHostEditor(frame, 'Из окна');
  await frame.locator('#doc-menu-open').click();
  await frame.locator('#account-save').click();
  await expect(frame.locator('#status-line')).toContainText('Saved to your account, encrypted.');
  await frame.locator('#doc-menu-open').click();
  await frame.locator('#account-open').click();
  // The window opens the copy itself, as Import does.
  await frame.getByRole('dialog', { name: 'Open from account' }).getByRole('button', { name: /Untitled document/ }).click();
  await expect(frame.locator('#status-line')).toContainText('Opened a copy of “Untitled document” from your account.');
  await expect(frame.locator('#editor')).toHaveValue('Из окна');
});
