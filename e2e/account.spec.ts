import { expect, test } from '@playwright/test';
import { dialog, group, ORIGIN, serveAccount, setUp, signIn, unlockWithCode } from './account-helpers';
import { openSettings } from './settings-helpers';
import { openMasterKeyCopy, type WrappedMasterKey } from '../src/account/keys';

// Settings → Account (#435): sign in, set up encryption, lock and unlock.
test.use({ serviceWorkers: 'block' });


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
  await expect(group(page).locator('#account-status')).toHaveText('Unlocked on this page until you lock it, close the page, or do not use your account for an hour.');

  // A reload forgets the key and the sign-in.
  await page.reload();
  await openSettings(page);
  await expect(group(page).locator('#account-summary')).toHaveText('Not signed in.');
});

test('says that the account is already set up instead of showing another recovery code (#628)', async ({ page, context, browser }) => {
  const { server } = await serveAccount(context);
  await signIn(page);
  await expect(group(page).getByRole('button', { name: 'Set up encryption…' })).toBeVisible();

  // Another device sets the account up while this page still offers to.
  const other = await browser.newContext({ serviceWorkers: 'block' });
  await serveAccount(other, 'user_a', ORIGIN, server);
  const otherPage = await other.newPage();
  await signIn(otherPage, `${ORIGIN}/editor.html`);
  const code = await setUp(otherPage);
  await other.close();

  await group(page).getByRole('button', { name: 'Set up encryption…' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('This account is already set up. Unlock it with its recovery code.');
  await expect(dialog(page, 'Set up encryption')).toHaveCount(0);
  await unlockWithCode(page, code);
});

test('locks as soon as the page wakes after a sleep longer than an hour (#620)', async ({ page, context }) => {
  await page.clock.install();
  await serveAccount(context);
  await signIn(page);
  await setUp(page);
  const wake = () => page.evaluate(() => void window.dispatchEvent(new Event('pageshow')));
  await wake();
  await expect(group(page).locator('#account-summary')).toHaveText('Unlocked on this page. Unlock methods: Recovery code.');
  // The clock moves on but no timer fires, as while a device sleeps.
  await page.clock.setSystemTime(Date.now() + 9 * 60 * 60 * 1000);
  await wake();
  await expect(group(page).locator('#account-status')).toHaveText('Locked after an hour without account use.');
  await expect(group(page).locator('#account-summary')).toHaveText('Signed in. Encryption is locked on this page.');
});

test('offers no new passphrase, still unlocks with an older one and removes it, and replaces the recovery code and master key', async ({ page, context }) => {
  const { server } = await serveAccount(context);
  await signIn(page);
  const oldCode = await setUp(page);
  const passphraseButtons = group(page).getByRole('button', { name: /passphrase/i });
  await expect(group(page).getByRole('button', { name: 'New recovery code…' })).toBeVisible();
  await expect(passphraseButtons).toHaveCount(0);

  // A passphrase set by an earlier version of the app, before it stopped offering one (#448).
  const [stored] = await server.store.keys('user_a');
  const copy = await openMasterKeyCopy(JSON.parse(stored!.wrapped) as WrappedMasterKey, oldCode);
  const wrapped = await copy.wrap('passphrase', 'correct horse battery staple');
  copy.drop();
  await server.store.putKey('user_a', 'passphrase', stored!.key_id, JSON.stringify(wrapped), 0, Date.now());
  await signIn(page);
  await unlockWithCode(page, oldCode);
  await expect(group(page).locator('#account-summary')).toHaveText(/Unlock methods: (Recovery code, Passphrase|Passphrase, Recovery code)\./);
  await expect(passphraseButtons).toHaveText(['Remove passphrase…']);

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
  const removal = dialog(page, 'Remove passphrase?');
  await expect(removal).toContainText('You cannot add a passphrase again.');
  await expect(removal).toContainText('To revoke that access, choose New recovery code… afterwards.');
  await expect(removal).toContainText('make sure you have your recovery code; if not, choose New recovery code… first.');
  await removal.getByRole('button', { name: 'Remove' }).click();
  await expect(group(page).locator('#account-summary')).toHaveText('Unlocked on this page. Unlock methods: Recovery code.');
  await expect(passphraseButtons).toHaveCount(0);

  // A new recovery code replaces the master key: the old code stops working (#447).
  const keyBefore = (await server.store.keys('user_a'))[0]!.key_id;
  await group(page).getByRole('button', { name: 'New recovery code…' }).click();
  const fresh = dialog(page, 'New recovery code');
  await expect(fresh).toContainText('The old code stops working, even with a copy of your encrypted keys, and so do your passkey and passphrase');
  await expect(fresh).toContainText('can still read those copies, and the current version of each document until it is saved again.');
  const newCode = await fresh.getByRole('textbox', { name: 'Recovery code' }).inputValue();
  expect(newCode).not.toBe(oldCode);
  await fresh.getByRole('button', { name: 'I saved this code' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('New recovery code saved. The old code, passkey and passphrase no longer unlock this account.');
  await expect(group(page).locator('#account-summary')).toHaveText('Unlocked on this page. Unlock methods: Recovery code.');
  expect((await server.store.keys('user_a'))[0]!.key_id).not.toBe(keyBefore);

  await group(page).getByRole('button', { name: 'Lock' }).click();
  await group(page).getByRole('button', { name: 'Unlock with recovery code…' }).click();
  await dialog(page, 'Unlock with recovery code').getByRole('textbox', { name: 'Recovery code' }).fill(oldCode);
  await dialog(page, 'Unlock with recovery code').getByRole('button', { name: 'Unlock' }).click();
  await expect(dialog(page, 'Unlock with recovery code').getByRole('alert')).toBeVisible();
  await dialog(page, 'Unlock with recovery code').getByRole('textbox', { name: 'Recovery code' }).fill(newCode);
  await dialog(page, 'Unlock with recovery code').getByRole('button', { name: 'Unlock' }).click();
  await expect(group(page).locator('#account-summary')).toContainText('Unlocked on this page.');

  await group(page).getByRole('button', { name: 'Sign out' }).click();
  await expect(group(page).locator('#account-summary')).toHaveText('Not signed in.');
});

test('keeps the recovery code and says which document does not open when one blocks a new code (#790)', async ({ page, context }) => {
  const { server } = await serveAccount(context);
  await signIn(page);
  const code = await setUp(page);
  const [{ key_id: keyId }] = await server.store.keys('user_a');
  const savedAt = Date.UTC(2026, 0, 2, 3, 4, 5);
  const damaged = JSON.stringify({ v: 1, iv: 'A'.repeat(16), ct: 'A'.repeat(64) });
  await server.store.put('user_a', 'damaged', 0, { wrappedKey: damaged, sealedTitle: damaged }, new TextEncoder().encode(damaged), savedAt, { quotaBytes: null, maxDocuments: null });

  await group(page).getByRole('button', { name: 'New recovery code…' }).click();
  await dialog(page, 'New recovery code').getByRole('button', { name: 'I saved this code' }).click();
  const shown = await page.evaluate((time) => new Date(time).toLocaleString(), savedAt);
  await expect(group(page).locator('#account-status')).toHaveText(
    `The recovery code was not changed: the document saved to your account on ${shown} could not be decrypted, so its title is not known. Your old code still works.`,
  );
  expect((await server.store.keys('user_a')).map((key) => key.key_id)).toEqual([keyId]);
  await group(page).getByRole('button', { name: 'Lock' }).click();
  await unlockWithCode(page, code);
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

test('adds a passkey and unlocks with it', async ({ page, context, browserName }) => {
  // A virtual authenticator with PRF exists only in Chromium's DevTools protocol. WebAuthn needs a
  // domain, not an IP address, so this test uses localhost.
  test.skip(browserName !== 'chromium', 'Virtual WebAuthn authenticators with PRF are Chromium-only');
  const origin = 'http://localhost:4173';
  const { requests, server } = await serveAccount(context, 'user_a', origin);
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
  });
  await signIn(page, `${origin}/editor.html`);
  const code = await setUp(page);
  const before = requests.length;
  const puts = () => requests.slice(before).filter((request) => request.method === 'PUT');
  // The entered code is cleared from the field whatever the outcome.
  const codeField = async () => (await dialog(page, /^(Add a passkey|Replace passkey)$/).getByRole('textbox', { name: 'Recovery code' }).elementHandle())!;

  // Cancel stores nothing.
  await group(page).getByRole('button', { name: 'Add a passkey' }).click();
  const cancelled = await codeField();
  await cancelled.fill(code);
  await dialog(page, 'Add a passkey').getByRole('button', { name: 'Cancel' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('No passkey was added.');
  expect(await cancelled.evaluate((input: HTMLInputElement) => input.value)).toBe('');
  expect(puts()).toEqual([]);

  // The page's key cannot be exported (#448): adding a passkey asks for the recovery code once.
  await group(page).getByRole('button', { name: 'Add a passkey' }).click();
  const proof = dialog(page, 'Add a passkey');
  await expect(proof).toContainText('this page cannot copy your unlocked encryption key');
  await expect(proof.getByRole('button', { name: 'Use current passkey instead' })).toHaveCount(0);
  const wrong = await codeField();
  await wrong.fill('0000-0000-0000-0000-0000-0000-0000-0000');
  await proof.getByRole('button', { name: 'Continue' }).click();
  await expect(proof.getByRole('alert')).toHaveText('That recovery code does not unlock this account.');
  expect(await wrong.evaluate((input: HTMLInputElement) => input.value)).toBe('');
  expect(puts()).toEqual([]);
  const right = await codeField();
  await right.fill(code);
  await proof.getByRole('button', { name: 'Continue' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('Passkey added. It can unlock this account wherever the passkey is available.');
  await expect(group(page).locator('#account-summary')).toContainText('Passkey');
  const stored = requests.find((request) => request.method === 'PUT' && request.url.includes('/account/keys/passkey-prf'));
  expect(JSON.parse(stored!.body).wrapped).toMatchObject({ method: 'passkey-prf', credential: expect.any(String), prfSalt: expect.any(String) });

  await group(page).getByRole('button', { name: 'Lock' }).click();
  await group(page).getByRole('button', { name: 'Unlock with passkey' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('Unlocked on this page until you lock it, close the page, or do not use your account for an hour.');

  // Replacing it can use the current passkey instead of the code.
  await group(page).getByRole('button', { name: 'Replace passkey…' }).click();
  await dialog(page, 'Replace passkey?').getByRole('button', { name: 'Replace passkey' }).click();
  await dialog(page, 'Replace passkey').getByRole('button', { name: 'Use current passkey instead' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('Passkey replaced.');
  await group(page).getByRole('button', { name: 'Lock' }).click();
  await group(page).getByRole('button', { name: 'Unlock with passkey' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('Unlocked on this page until you lock it, close the page, or do not use your account for an hour.');

  expect(await right.evaluate((input: HTMLInputElement) => input.value)).toBe('');

  // A current passkey that does not open the stored wrapper changes nothing.
  const passkeyRow = (await server.store.keys('user_a')).find((key) => key.method === 'passkey-prf')!;
  const wrapper = JSON.parse(passkeyRow.wrapped) as WrappedMasterKey;
  const tampered = JSON.stringify({ ...wrapper, ct: (wrapper.ct.startsWith('A') ? 'B' : 'A') + wrapper.ct.slice(1) });
  await server.store.putKey('user_a', 'passkey-prf', passkeyRow.key_id, tampered, passkeyRow.version, Date.now());
  const keysBefore = await server.store.keys('user_a');
  const putsBefore = puts().length;
  await group(page).getByRole('button', { name: 'Replace passkey…' }).click();
  await dialog(page, 'Replace passkey?').getByRole('button', { name: 'Replace passkey' }).click();
  await dialog(page, 'Replace passkey').getByRole('button', { name: 'Use current passkey instead' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('That passkey does not unlock this account. No passkey was changed.');
  expect(puts()).toHaveLength(putsBefore);
  expect(await server.store.keys('user_a')).toEqual(keysBefore);

  await group(page).getByRole('button', { name: 'Remove passkey…' }).click();
  await dialog(page, 'Remove passkey?').getByRole('button', { name: 'Remove' }).click();
  await expect(group(page).locator('#account-summary')).toHaveText('Unlocked on this page. Unlock methods: Recovery code.');
});

test('a passkey without PRF is refused and nothing is stored', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Virtual WebAuthn authenticators are Chromium-only');
  const origin = 'http://localhost:4173';
  const { server } = await serveAccount(context, 'user_a', origin);
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: false },
  });
  await signIn(page, `${origin}/editor.html`);
  const code = await setUp(page);
  await group(page).getByRole('button', { name: 'Add a passkey' }).click();
  await dialog(page, 'Add a passkey').getByRole('textbox', { name: 'Recovery code' }).fill(code);
  await dialog(page, 'Add a passkey').getByRole('button', { name: 'Continue' }).click();
  await expect(group(page).locator('#account-status')).toHaveText('This passkey or browser cannot unlock encryption. Use the recovery code instead. No passkey was added.');
  expect((await server.store.keys('user_a')).map((key) => key.method)).toEqual(['recovery-code']);
});

test('says that the sign-in expired when the first account check refuses it (#631)', async ({ page, context }) => {
  await serveAccount(context);
  await context.route('https://api.typebridge.test/api/v1/account/keys', (route) =>
    route.fulfill({ status: 401, headers: { 'Access-Control-Allow-Origin': ORIGIN, 'Content-Type': 'application/json' }, body: '{"error":"unauthorized"}' }),
  );
  await signIn(page);
  await expect(group(page).locator('#account-status')).toHaveText('Your sign-in expired. Sign in again.');
  await expect(group(page).locator('#account-summary')).toHaveText('Not signed in.');
});

test('says that the saved code is useless when the connection drops after another device set up (#631)', async ({ page, context, browser }) => {
  const { server } = await serveAccount(context);
  await signIn(page);
  await group(page).getByRole('button', { name: 'Set up encryption…' }).click();
  const setUpDialog = dialog(page, 'Set up encryption');
  await expect(setUpDialog).toBeVisible();

  const other = await browser.newContext({ serviceWorkers: 'block' });
  await serveAccount(other, 'user_a', ORIGIN, server);
  const otherPage = await other.newPage();
  await signIn(otherPage, `${ORIGIN}/editor.html`);
  await setUp(otherPage);
  await other.close();

  // Saving reads the keys and finds the other device's; the read after that fails.
  let reads = 0;
  await context.route('https://api.typebridge.test/api/v1/account/keys', async (route) => {
    if (route.request().method() === 'GET' && ++reads > 1) return route.abort('connectionfailed');
    return route.fallback();
  });
  await setUpDialog.getByRole('button', { name: 'I saved this code' }).click();
  await expect(group(page).locator('#account-status')).toHaveText(/^Another device set this account up meanwhile\./);
});
