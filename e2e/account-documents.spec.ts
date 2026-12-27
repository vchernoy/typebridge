import { expect, test, type Page } from '@playwright/test';
import { dialog, ORIGIN, serveAccount, setUp, signIn, unlockWithCode } from './account-helpers';
import { accountTestServer } from '../server/src/test-account-server';
import { closeSettings, documentAction, fillHostEditor, openSettings, setAutosave, setHostAutosave, currentDocumentId, selectDocument } from './settings-helpers';

// Documents → Save to account / Open from account… (#435): one document at a time, encrypted in
// the browser, with a conflict choice when another device saved first.
test.use({ serviceWorkers: 'block' });

const status = (page: Page) => page.locator('#status-line');

async function write(page: Page, title: string, text: string): Promise<void> {
  await page.locator('#draft-title').fill(title);
  await page.locator('#editor').fill(text);
}

/** Until the last document is saved, its fields stay editable: text typed too early is still its own. */
async function newDocument(page: Page): Promise<void> {
  await documentAction(page, '#new-draft');
  await expect(page.locator('#editor')).toHaveValue('');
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
  await chooser.getByRole('button', { name: /^Заметки/ }).click();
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
  await dialog(phone, 'Open from account').getByRole('button', { name: /^Заметки/ }).click();
  await expect(phone.locator('#editor')).toHaveValue('Изменено на ноутбуке');
  await laptopContext.close();
  await phoneContext.close();
});

test('keeping unsaved private text says the account copy was only saved in Documents', async ({ page, context }) => {
  await serveAccount(context);
  await signIn(page);
  await setUp(page);
  await closeSettings(page);
  await write(page, 'Account note', 'From the account');
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');

  await setAutosave(page, false);
  await page.locator('#editor').fill('Private unsaved text');
  await documentAction(page, '#account-open');
  await dialog(page, 'Open from account').getByRole('button', { name: /^Account note/ }).click();
  await page.getByRole('dialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Keep editing' }).click();
  await expect(status(page)).toContainText('A copy of “Account note” from your account was saved in Documents; current text was kept.');
  await expect(page.locator('#editor')).toHaveValue('Private unsaved text');
});

test('says plainly when the account is full of documents or gets too many requests', async ({ page, context }) => {
  let allowed = true;
  const server = accountTestServer({ now: () => Date.now(), origin: ORIGIN, env: { ACCOUNT_DOCUMENT_LIMIT: '1' }, limiter: { allow: async () => allowed } });
  await serveAccount(context, 'user_a', ORIGIN, server);
  await signIn(page);
  await setUp(page);
  await closeSettings(page);
  await write(page, 'First', 'One');
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');

  allowed = false;
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Not saved to your account. Too many account requests in a short time. Wait a minute and try again.');
  await documentAction(page, '#account-open');
  await expect(status(page)).not.toContainText('Not saved');
  await expect(status(page)).toContainText('Too many account requests in a short time. Wait a minute and try again.');

  // The copy opened from the account is another local document, but the same account one.
  allowed = true;
  await documentAction(page, '#account-open');
  await dialog(page, 'Open from account').getByRole('button', { name: /^First/ }).click();
  await expect(status(page)).toContainText('Opened a copy of “First” from your account.');
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');

  await newDocument(page);
  await write(page, 'Second', 'Two');
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Not saved: your account cannot hold any more documents (the limit is 1). Documents already in it can still be saved. Delete one you no longer need in Open from account… to make room, or export this one as a file instead.');

  // #607's total-id-limit response, even before its Worker changes are merged.
  await context.route('**/account/docs/**', async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    return route.fulfill({ status: 403, headers: { 'Access-Control-Allow-Origin': ORIGIN }, json: { error: 'document_limit', documentLimit: 5, deletedIncluded: true } });
  });
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Not saved: your account has reached its document history limit (the limit is 5), including deleted documents. Deleting a document will not make room for a new one. Documents already in the account can still be saved. Export this one as a file instead.');
});

test('deletes account documents from the list after a question and keeps the local ones', async ({ page, context }) => {
  await serveAccount(context);
  await signIn(page);
  await setUp(page);
  await closeSettings(page);
  await write(page, 'Older', 'Still here');
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');
  await newDocument(page);
  await write(page, 'Newer', 'y'.repeat(20_000));
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');

  const list = dialog(page, 'Open from account');
  const remove = (title: string) => list.getByRole('button', { name: `Delete “${title}” from your account`, exact: true });
  const usedKb = async () => Number(/copy here as a new document\. (\d+) KB of/.exec(await list.innerText())?.[1]);
  await documentAction(page, '#account-open');
  await expect(list.getByRole('button', { name: /^Newer/ })).toBeFocused();
  const before = await usedKb();
  expect(before).toBeGreaterThan(19);

  // Keep, or Escape, changes nothing and comes back to the same button.
  const question = dialog(page, 'Delete “Newer” from your account?');
  await remove('Newer').click();
  await expect(question).toContainText('This removes it from the account for all your devices. Copies saved on your devices stay.');
  await expect(question.getByRole('button', { name: 'Keep' })).toBeFocused();
  await question.getByRole('button', { name: 'Keep' }).click();
  await expect(remove('Newer')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(question).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(remove('Newer')).toBeFocused();

  // Deleting goes on to the next document, with the space freed, and to Cancel after the last one.
  await remove('Newer').click();
  await question.getByRole('button', { name: 'Delete' }).click();
  await expect(list).toHaveAccessibleDescription('Deleted from your account.');
  await expect(remove('Newer')).toHaveCount(0);
  await expect(list.getByRole('button', { name: /^Older/ })).toBeFocused();
  expect(await usedKb()).toBeLessThan(before);
  await remove('Older').click();
  await dialog(page, 'Delete “Older” from your account?').getByRole('button', { name: 'Delete' }).click();
  await expect(list).toContainText('No documents in your account.');
  await expect(list.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(page.locator('#doc-menu-open')).toBeFocused();

  // The local document stays, and saving it asks before it puts the account copy back.
  await expect(page.locator('#draft-title')).toHaveValue('Newer');
  await expect(page.locator('#editor')).toHaveValue('y'.repeat(20_000));
  await documentAction(page, '#account-save');
  await dialog(page, 'Deleted from your account').getByRole('button', { name: 'Cancel' }).click();
  await expect(status(page)).toContainText('Not saved to your account.');
  await documentAction(page, '#account-save');
  await dialog(page, 'Deleted from your account').getByRole('button', { name: 'Save again' }).click();
  await expect(status(page)).toContainText('Saved to your account, encrypted.');
});

test('asks before saving back a document that another device deleted', async ({ page, context }) => {
  const { server } = await serveAccount(context);
  await page.goto('/editor.html');
  await signIn(page);
  await setUp(page);
  await closeSettings(page);
  await write(page, 'Gone', 'Kept here');
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');
  const [saved] = await server.store.list('user_a');
  await server.store.delete('user_a', saved!.id, saved!.revision, Date.now());

  await documentAction(page, '#account-save');
  await dialog(page, 'Deleted from your account').getByRole('button', { name: 'Cancel' }).click();
  await expect(status(page)).toContainText('Not saved to your account.');
  expect(await server.store.list('user_a')).toEqual([]);
  await expect(page.locator('#editor')).toHaveValue('Kept here');
  await documentAction(page, '#account-save');
  await dialog(page, 'Deleted from your account').getByRole('button', { name: 'Save again' }).click();
  await expect(status(page)).toContainText('Saved to your account, encrypted.');
  expect(await server.store.list('user_a')).toMatchObject([{ id: saved!.id, revision: 2 }]);
});

test('replacing a newer copy does not bring back one deleted while asking', async ({ page, context }) => {
  const { server } = await serveAccount(context);
  await page.goto('/editor.html');
  await signIn(page);
  await setUp(page);
  await closeSettings(page);
  await write(page, 'Race', 'Kept here');
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');
  const [saved] = await server.store.list('user_a');
  // Another device saves a newer copy, then deletes it while the question is open.
  const found = (await server.store.get('user_a', saved!.id))!;
  await server.store.put('user_a', saved!.id, saved!.revision, found.doc, found.content, Date.now(), { quotaBytes: null, maxDocuments: null });

  await documentAction(page, '#account-save');
  const question = dialog(page, 'Account copy changed');
  await expect(question).toBeVisible();
  await server.store.delete('user_a', saved!.id, saved!.revision + 1, Date.now());
  await question.getByRole('button', { name: 'Replace account copy' }).click();
  await expect(status(page)).toContainText('Not saved: this document was deleted from your account.');
  expect(await server.store.list('user_a')).toEqual([]);
  await expect(page.locator('#editor')).toHaveValue('Kept here');
  await documentAction(page, '#account-save');
  await expect(dialog(page, 'Deleted from your account')).toBeVisible();
});

test('warns when the account returns an older copy or a deleted one, and still opens it', async ({ page, context }) => {
  const { server } = await serveAccount(context);
  await signIn(page);
  await setUp(page);
  await closeSettings(page);
  await write(page, 'Report', 'First');
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');
  const restore = server.backUp();
  await page.locator('#editor').fill('Second');
  await documentAction(page, '#account-save');
  await expect.poll(async () => (await server.store.list('user_a'))[0]?.revision).toBe(2);
  await expect(status(page)).toContainText('Saved to your account, encrypted.');
  restore();

  // The save says which way the account copy differs.
  await page.locator('#editor').fill('Third');
  await documentAction(page, '#account-save');
  const conflict = dialog(page, 'Account copy is older');
  await expect(conflict).toContainText('The copy in your account (revision 1) is older than the one this device last saw there (revision 2).');
  await conflict.getByRole('button', { name: 'Cancel' }).click();
  await expect(status(page)).toContainText('Not saved to your account.');

  const list = dialog(page, 'Open from account');
  const row = list.getByRole('button', { name: /^Report/ });
  const question = dialog(page, 'Older account copy');
  await documentAction(page, '#account-open');
  await expect(row).toContainText('Older than the copy this device saw');
  await row.click();
  await expect(question).toContainText('Your account returned an older version of “Report” (revision 1; this device saw 2).');
  // Escape declines: the list comes back to the same document and nothing was opened.
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await expect(page.locator('#editor')).toHaveValue('Third');
  await row.click();
  await question.getByRole('button', { name: 'Open anyway' }).click();
  await expect(status(page)).toContainText('Opened a copy of “Report” from your account.');
  await expect(page.locator('#editor')).toHaveValue('First');

  // Accepted once: no more warnings about it, and saving the opened copy continues from there.
  await documentAction(page, '#account-open');
  await expect(row).not.toContainText('Older than');
  await list.getByRole('button', { name: 'Delete “Report” from your account' }).click();
  await dialog(page, 'Delete “Report” from your account?').getByRole('button', { name: 'Delete' }).click();
  await expect(list).toContainText('No documents in your account.');
  await page.keyboard.press('Escape');

  // The deleted document comes back.
  restore();
  await documentAction(page, '#account-open');
  await expect(row).toContainText('This device deleted it from your account');
  await row.click();
  await dialog(page, 'Deleted account copy').getByRole('button', { name: 'Open anyway' }).click();
  await expect(status(page)).toContainText('Opened a copy of “Report” from your account.');
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');
  expect((await server.store.list('user_a')).map((entry) => entry.revision)).toEqual([2]);
});

test('says why an account document was not deleted', async ({ browser }) => {
  let allowed = true;
  const server = accountTestServer({ now: () => Date.now(), origin: ORIGIN, limiter: { allow: async () => allowed } });
  const laptopContext = await browser.newContext();
  const phoneContext = await browser.newContext();
  const { requests } = await serveAccount(laptopContext, 'user_a', ORIGIN, server);
  await serveAccount(phoneContext, 'user_a', ORIGIN, server);
  const laptop = await laptopContext.newPage();
  const phone = await phoneContext.newPage();
  await signIn(laptop);
  const code = await setUp(laptop);
  await closeSettings(laptop);
  await write(laptop, 'Shared', 'From the laptop');
  await documentAction(laptop, '#account-save');
  await expect(status(laptop)).toContainText('Saved to your account, encrypted.');
  const id = decodeURIComponent(/\/account\/docs\/([^?]+)/.exec(requests.find((request) => request.method === 'PUT' && request.url.includes('/account/docs/'))!.url)![1]!);
  await signIn(phone);
  await unlockWithCode(phone, code);
  await closeSettings(phone);

  const list = dialog(phone, 'Open from account');
  const question = dialog(phone, 'Delete “Shared” from your account?');
  const deleteShared = async () => {
    await list.getByRole('button', { name: 'Delete “Shared” from your account' }).click();
    await question.getByRole('button', { name: 'Delete' }).click();
  };

  // Saved from another device after the phone listed it: nothing newer is lost.
  await documentAction(phone, '#account-open');
  await expect(list).toBeVisible();
  await laptop.locator('#editor').fill('Newer from the laptop');
  await documentAction(laptop, '#account-save');
  await expect.poll(async () => (await server.store.get('user_a', id))?.doc.revision).toBe(2);
  await deleteShared();
  await expect(list).toHaveAccessibleDescription('Not deleted: this document was saved from another device. Check it and try again.');
  await expect(list.getByRole('button', { name: /^Shared/ })).toBeFocused();

  // Too many requests, a lost connection and an expired sign-in are told apart.
  allowed = false;
  await deleteShared();
  await expect(list).toHaveCount(0);
  await expect(status(phone)).toContainText('Too many account requests in a short time. Wait a minute and try again.');
  allowed = true;
  await documentAction(phone, '#account-open');
  let answer: 'abort' | 401 | undefined = 'abort';
  await phoneContext.route('**/account/docs/**', async (route) => {
    if (route.request().method() !== 'DELETE' || answer === undefined) return route.fallback();
    return answer === 'abort' ? route.abort() : route.fulfill({ status: answer, headers: { 'Access-Control-Allow-Origin': ORIGIN }, json: { error: 'unauthorized' } });
  });
  await deleteShared();
  await expect(list).toHaveAccessibleDescription('Could not delete the account document. Try again.');
  answer = 401;
  await deleteShared();
  await expect(list).toHaveCount(0);
  await expect(status(phone)).toContainText('Sign in and unlock your account in Settings → Account first.');
  expect((await server.store.get('user_a', id))?.doc.revision).toBe(2);

  // Deleted by another device meanwhile.
  answer = undefined;
  await documentAction(phone, '#account-open');
  await expect(list).toBeVisible();
  await server.store.delete('user_a', id, 2, Date.now());
  await deleteShared();
  await expect(list).toHaveAccessibleDescription('This document was already deleted.');
  await expect(list).toContainText('No documents in your account.');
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
  await frame.getByRole('dialog', { name: 'Open from account' }).getByRole('button', { name: /^Untitled document/ }).click();
  await expect(frame.locator('#status-line')).toContainText('Opened a copy of “Untitled document” from your account.');
  await expect(frame.locator('#editor')).toHaveValue('Из окна');
});

test('locks after an hour without account use, keeps the text, and the next save asks to unlock', async ({ page, context }) => {
  await page.clock.install();
  await serveAccount(context);
  await signIn(page);
  const code = await setUp(page);
  await closeSettings(page);
  await write(page, 'Kept', 'First');
  // A save half an hour in starts the hour again; typing does not.
  await page.clock.fastForward('30:00');
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');
  await page.clock.fastForward('45:00');
  await openSettings(page);
  await expect(page.locator('#account-summary')).toHaveText('Unlocked on this page. Unlock methods: Recovery code.');
  await closeSettings(page);
  await page.locator('#editor').fill('Second');
  await page.clock.fastForward('15:00');

  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Sign in and unlock your account in Settings → Account first.');
  await expect(page.locator('#account-status')).toHaveText('Locked after an hour without account use.');
  await expect(page.locator('#account-summary')).toHaveText('Signed in. Encryption is locked on this page.');
  await expect(page.locator('#editor')).toHaveValue('Second');
  await unlockWithCode(page, code);
  await closeSettings(page);
  await documentAction(page, '#account-save');
  await expect(status(page)).toContainText('Saved to your account, encrypted.');
  await expect(page.locator('#editor')).toHaveValue('Second');
});

for (const choice of ['delete', 'older-copy'] as const) {
  test(`a declined ${choice} account question yields to a queued window close (#666)`, async ({ page, context }) => {
    const server = accountTestServer({ now: () => Date.now(), origin: ORIGIN });
    const { requests } = await serveAccount(context, 'user_a', ORIGIN, server);
    await signIn(page, '/');
    await setUp(page);
    await closeSettings(page);
    await expect(page.frameLocator('.host-window iframe').first().locator('#editor')).toBeEnabled();
    await page.getByRole('button', { name: 'New window' }).click();
    const shell = page.locator('.host-window[data-window-id="w2"]');
    const frame = shell.frameLocator('iframe');
    await expect(frame.locator('#editor')).toBeEnabled();
    await shell.locator('.host-window-title').fill('Account note');
    await shell.locator('.host-window-title').press('Enter');
    await expect(frame.locator('#draft-title')).toHaveValue('Account note');
    await fillHostEditor(frame, 'Original account text');
    const action = async (selector: string) => {
      if (await frame.locator('#doc-menu').isHidden()) await frame.locator('#doc-menu-open').click();
      await frame.locator(selector).click();
    };
    const save = async () => {
      await action('#account-save');
      await expect(frame.locator('#account-save')).toBeEnabled();
      await expect(frame.locator('#status-line')).toContainText('Saved to your account, encrypted.');
    };
    await save();
    if (choice === 'older-copy') {
      const restore = server.backUp();
      await fillHostEditor(frame, 'Newer account text');
      await save();
      restore();
    }
    await setHostAutosave(page, false);
    await fillHostEditor(frame, 'Private unsaved text');
    await expect(frame.locator('#save-indicator')).toHaveText('Not saved');
    await action('#account-open');
    const list = frame.getByRole('dialog', { name: 'Open from account', exact: true });
    const control = list.getByRole('button', { name: choice === 'delete' ? 'Delete “Account note” from your account' : /^Account note/ });
    const question = frame.getByRole('dialog', { name: choice === 'delete' ? 'Delete “Account note” from your account?' : 'Older account copy', exact: true });
    const cancel = question.getByRole('button', { name: choice === 'delete' ? 'Keep' : 'Cancel', exact: true });
    // Without a competing question, cancellation must preserve the normal reopen/focus behavior.
    await control.click();
    await cancel.click();
    await expect(list).toBeVisible();
    await expect(control).toBeFocused();
    await control.click();
    await expect(question).toBeVisible();
    await shell.locator('.host-window-close').click();
    await cancel.click();
    const close = frame.getByRole('dialog', { name: 'Close without saving?', exact: true });
    await expect(close).toBeVisible();
    await expect(frame.locator('#account-open-dialog')).toHaveCount(0);
    await expect(close.getByRole('button', { name: 'Keep editing' })).toBeFocused();
    await close.getByRole('button', { name: 'Keep editing' }).click();
    await expect(close).toHaveCount(0);
    await expect(shell).toBeVisible();
    await expect(frame.locator('#editor')).toHaveValue('Private unsaved text');
    await expect(page.locator('.host-window')).toHaveCount(2);
    // Cancelling the host close leaves account controls usable for an explicit later reopen.
    await action('#account-open');
    await expect(list).toBeVisible();
    await list.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(list).toHaveCount(0);
    expect(requests.filter(r => r.method === 'DELETE')).toHaveLength(0);
  });
}


for (const choice of ['accept', 'replace'] as const) {
  test(`an old local copy asks after a restored account counter catches up; ${choice} (#662)`, async ({ page, context }) => {
    const { server } = await serveAccount(context);
    await signIn(page);
    await setUp(page);
    await closeSettings(page);
    await write(page, 'Restore report', 'First history one');
    await documentAction(page, '#account-save');
    await expect(status(page)).toContainText('Saved to your account, encrypted.');
    const restore = server.backUp();
    await expect.poll(() => currentDocumentId(page)).not.toBe('');
    const original = await currentDocumentId(page);
    const save = async (text: string, revision: number): Promise<void> => {
      await page.locator('#editor').fill(text);
      await documentAction(page, '#account-save');
      await expect.poll(async () => (await server.store.list('user_a'))[0]?.revision).toBe(revision);
      await expect(status(page)).toContainText('Saved to your account, encrypted.');
    };
    await save('First history two', 2);
    await save('First history three', 3);
    if (choice === 'replace') {
      // The old document and the incoming copy have identical text. Hold GET so an
      // unchanged textarea cannot accidentally stand in for completion of Open.
      let release!: () => void, started!: () => void;
      const held = new Promise<void>(done => { release = done; });
      const requested = new Promise<void>(done => { started = done; });
      const pattern = '**/api/v1/account/docs/*';
      await context.route(pattern, async route => {
        if (route.request().method() === 'GET') { started(); await held; }
        await route.fallback();
      });
      try {
        await documentAction(page, '#account-open');
        await dialog(page, 'Open from account').getByRole('button', { name: /^Restore report/ }).click();
        await requested;
        expect(await currentDocumentId(page)).toBe(original);
        release();
        await expect(status(page)).toContainText('Opened a copy of “Restore report” from your account.');
        await expect.poll(() => currentDocumentId(page)).not.toBe(original);
        await expect(page.locator('#editor')).toHaveValue('First history three');
      } finally {
        release();
        await context.unroute(pattern);
      }
    }
    restore();
    if (choice === 'accept') {
      await documentAction(page, '#account-open');
      await dialog(page, 'Open from account').getByRole('button', { name: /^Restore report/ }).click();
      await dialog(page, 'Older account copy').getByRole('button', { name: 'Open anyway' }).click();
      await expect(page.locator('#editor')).toHaveValue('First history one');
      await save('Restored history two', 2);
    } else {
      await page.locator('#editor').fill('Restored history two');
      await documentAction(page, '#account-save');
      await dialog(page, 'Account copy is older').getByRole('button', { name: 'Replace account copy' }).click();
      await expect.poll(async () => (await server.store.list('user_a'))[0]?.revision).toBe(2);
    }
    await save('Restored history three', 3);
    await selectDocument(page, original);
    await expect(page.locator('#editor')).toHaveValue('First history three');
    await page.locator('#editor').fill('Keep this original local text');
    await documentAction(page, '#account-save');
    await dialog(page, 'Account copy changed').getByRole('button', { name: 'Cancel' }).click();
    await expect(status(page)).toContainText('Not saved to your account.');
    await expect(page.locator('#editor')).toHaveValue('Keep this original local text');
    expect((await server.store.list('user_a'))[0]?.revision).toBe(3);
  });
}
