import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { currentDocumentId, setAutosave } from './settings-helpers';
import { decodeSharePayload, encodeSharePayload, sharePayloadFromHash } from '../src/editor/share-link';

// Quiz attempts persist beside reader inputs (#327), through ActiveMD's quiz state API.
const seeded = '# Seeded\n\n```calc\ninput price = 40 in 1..200\ninput variant = 1 in 1..1000\na = randInt(variant, 2, 9)\nb = randInt(variant, 2, 9, 1)\n```\n\n'
  + ':edit[Shirt price]{input=price step=1}\n\n'
  + ':::question{type=number}\nVariant :value[variant]: what is :value[a] × :value[b]?\n\n:answer[a * b]\n:::\n\n'
  + ':::question{type=single}\nWhich is larger?\n\n::choice[11]{correct}\n::choice[10]\n:::\n\n::quiz-submit[Check]{seed=variant}\n';

async function makeDocument(page: Page, text = seeded) {
  await page.goto('/editor.html'); await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill(text);
  await page.locator('#doc-menu-open').click(); await page.locator('#document-format').selectOption('markdown'); await page.locator('#doc-menu-open').click();
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
}
async function preview(page: Page) {
  await page.locator('#document-view-preview').click(); await expect(page.locator('#rendered-document .active-doc')).toBeVisible();
}
type Row = { id: string; revision: number; inputs: [string, number][]; quiz?: { version: 1; groups: Array<{ status: string; inputs: [string, number][] }> } };
async function states(page: Page, prefix: string) {
  return page.evaluate(prefix => new Promise<Row[]>(resolve => {
    const r = indexedDB.open('typebridge'); r.onsuccess = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('readerStates')) { db.close(); resolve([]); return; }
      const q = db.transaction('readerStates').objectStore('readerStates').getAll();
      q.onsuccess = () => { db.close(); resolve((q.result as Row[]).filter(row => row.id.startsWith(prefix))); };
    };
  }), prefix);
}
const numbers = async (root: Locator) => (await root.locator('output').allTextContents()).map(Number);
async function startAndCheck(root: Locator) {
  await root.getByRole('button', { name: 'Start' }).click();
  const [variant, a, b] = await numbers(root);
  await root.getByRole('textbox', { name: 'Your answer' }).fill(String(a! * b!));
  await root.getByRole('group', { name: 'Question 2' }).getByRole('radio', { name: '11' }).check();
  await root.getByRole('button', { name: 'Check' }).click();
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');
  return [variant, a, b];
}

test('editor: a checked attempt survives reload with its score, answers and numbers; prose edits keep it, quiz edits drop it', async ({ page }) => {
  await makeDocument(page); await preview(page);
  const root = page.locator('#rendered-document');
  const drawn = await startAndCheck(root);
  await expect(page.locator('#editable-input-status')).toHaveText('Inputs saved on this device.');
  const [row] = await states(page, 'editable:');
  expect(row.quiz?.groups).toHaveLength(1);
  expect(row.quiz?.groups[0]).toMatchObject({ status: 'checked' });
  await page.reload();
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');
  expect(await numbers(root)).toEqual(drawn);
  await expect(root.getByRole('textbox', { name: 'Your answer' })).toHaveValue(String(drawn[1]! * drawn[2]!));
  await expect(root.getByRole('textbox', { name: 'Your answer' })).toBeDisabled();
  await expect(root.getByRole('group', { name: 'Question 2' }).getByRole('radio', { name: '11' })).toBeChecked();
  await expect(root.getByRole('button', { name: 'Retake' })).toBeVisible();

  // Prose outside the quiz is not part of ActiveMD's fingerprint.
  await page.locator('#document-view-edit').click();
  await page.locator('#editor').fill(seeded.replace('# Seeded', '# Seeded quiz\n\nAn intro paragraph.'));
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await preview(page);
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');

  // Changing a question's answer drops the saved attempt: the group starts Not started.
  await page.locator('#document-view-edit').click();
  await page.locator('#editor').fill(seeded.replace(':answer[a * b]', ':answer[a * b + 0]'));
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await preview(page);
  await expect(root.getByRole('button', { name: 'Start' })).toBeVisible();
  await expect(root.locator('.active-quiz-status')).not.toHaveText(/Score/);
  await page.reload();
  await expect(root.getByRole('button', { name: 'Start' })).toBeVisible();
});

test('editor: a started draft keeps unfinished text, and Reset clears the saved attempt', async ({ page }) => {
  await makeDocument(page); await preview(page);
  const root = page.locator('#rendered-document');
  await root.getByRole('button', { name: 'Start' }).click();
  const drawn = await numbers(root);
  await root.getByRole('textbox', { name: 'Your answer' }).fill('1.');
  await expect(page.locator('#editable-input-status')).toHaveText('Inputs saved on this device.');
  expect((await states(page, 'editable:'))[0].quiz?.groups[0]).toMatchObject({ status: 'started' });
  await page.reload();
  await expect(root.getByRole('textbox', { name: 'Your answer' })).toHaveValue('1.');
  await expect(root.getByRole('textbox', { name: 'Your answer' })).toBeEnabled();
  await expect(root.getByRole('button', { name: 'Check' })).toBeVisible();
  expect(await numbers(root)).toEqual(drawn);

  await page.locator('#editable-input-reset').click();
  await expect(root.getByRole('button', { name: 'Start' })).toBeVisible();
  await expect(page.locator('#editable-input-status')).toHaveText('Inputs saved on this device.');
  const [row] = await states(page, 'editable:');
  expect(row.quiz).toBeUndefined();
  expect(row.inputs).toEqual([]);
  await page.reload();
  await expect(root.getByRole('button', { name: 'Start' })).toBeVisible();
});

test('editor: a private document keeps its attempt in memory only and writes nothing', async ({ page }) => {
  await makeDocument(page);
  await setAutosave(page, false);
  await preview(page);
  const root = page.locator('#rendered-document');
  await startAndCheck(root);
  await expect(page.locator('#editable-input-status')).toContainText('temporary');
  await page.locator('#document-view-edit').click(); await preview(page);
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');
  await page.clock.install(); await page.clock.fastForward(1000);
  expect(await states(page, 'editable:')).toEqual([]);
});

test('editor Share with current parameters carries the attempt; the recipient sees it at once and keeps their own later', async ({ page, browser }) => {
  await makeDocument(page); await preview(page);
  const root = page.locator('#rendered-document');
  const drawn = await startAndCheck(root);
  await page.locator('#share-open').click();
  const dialog = page.getByRole('dialog', { name: 'Share link', exact: true });
  const url = dialog.locator('#share-url');
  const defaultsLink = await url.inputValue();
  await expect(dialog).toContainText('current quiz answers and results');
  await dialog.getByLabel('Include current parameters').check();
  await expect(dialog.locator('#share-copy')).toBeEnabled();
  await expect.poll(async () => (await url.inputValue()) !== defaultsLink).toBe(true);
  const link = await url.inputValue();
  const decoded = await decodeSharePayload(sharePayloadFromHash(new URL(link).hash), { inputSnapshots: true });
  expect(decoded).toMatchObject({ ok: true, document: { quiz: { version: 1, groups: [{ status: 'checked' }] } } });
  expect((await decodeSharePayload(sharePayloadFromHash(new URL(defaultsLink).hash), { inputSnapshots: true }))).not.toHaveProperty('document.quiz');
  await page.keyboard.press('Escape');

  const context = await browser.newContext({ storageState: {
    cookies: [], origins: [{ origin: new URL(link).origin, localStorage: [{ name: 'typebridge.welcomeSeen.v1', value: '1' }] }],
  } });
  try {
    const recipient = await context.newPage();
    const read = recipient.locator('#read-text');
    await recipient.goto(defaultsLink);
    await expect(read.getByRole('button', { name: 'Start' })).toBeVisible();
    await recipient.goto(link);
    await expect(read.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');
    expect(await numbers(read)).toEqual(drawn);
    // The recipient's own Retake is saved locally and wins over the link on reopening.
    await read.getByRole('button', { name: 'Retake' }).click();
    await expect(read.getByRole('button', { name: 'Check' })).toBeVisible();
    await expect(recipient.locator('#reader-input-status')).toHaveText('Inputs saved on this device.');
    await recipient.reload();
    await expect(read.getByRole('button', { name: 'Check' })).toBeVisible();
    await expect(read.locator('.active-quiz-status')).not.toHaveText(/Score/);
    // Reset returns to Not started and writes an empty record, so the link's attempt does not return.
    await recipient.locator('#reader-input-reset').click();
    await expect(read.getByRole('button', { name: 'Start' })).toBeVisible();
    await expect(recipient.locator('#reader-input-status')).toHaveText('Inputs saved on this device.');
    expect((await states(recipient, 'shared:'))[0]).not.toHaveProperty('quiz');
    await recipient.reload();
    await expect(read.getByRole('button', { name: 'Start' })).toBeVisible();
  } finally { await context.close(); }
});

for (const privateSession of [false, true]) test(`shared page remembers an attempt locally unless Private session is on (private=${privateSession})`, async ({ page }) => {
  if (privateSession) await page.addInitScript(() => localStorage.setItem('typebridge.autosave.v1', 'off'));
  const made = await encodeSharePayload({ title: 'Seeded', text: seeded, format: 'markdown', view: 'rendered', edit: false });
  if (!made.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + made.payload);
  const root = page.locator('#read-text');
  const drawn = await startAndCheck(root);
  if (privateSession) {
    await expect(page.locator('#reader-input-status')).toContainText('temporary');
    await page.clock.install(); await page.clock.fastForward(1000);
    expect(await states(page, 'shared:')).toEqual([]);
    await page.reload();
    await expect(root.getByRole('button', { name: 'Start' })).toBeVisible();
    return;
  }
  await expect(page.locator('#reader-input-status')).toHaveText('Inputs saved on this device.');
  expect((await states(page, 'shared:'))[0].quiz?.groups[0]).toMatchObject({ status: 'checked' });
  // The drawn seed is part of the attempt, not a parameter with an older value (#598).
  await page.locator('#read-share').click();
  const dialog = page.getByRole('dialog', { name: 'Share link', exact: true });
  await dialog.getByLabel('Include current parameters').check();
  await expect(dialog.locator('#share-inputs-summary')).toHaveText('Readers start with your 1 current parameter and current quiz answers and results.');
  await expect(dialog.locator('#share-copy')).toBeEnabled();
  const shared = await decodeSharePayload(sharePayloadFromHash(new URL(await dialog.locator('#share-url').inputValue()).hash), { inputSnapshots: true });
  expect(shared).toMatchObject({ ok: true, document: { inputs: { values: [['price', 40]] }, quiz: { groups: [{ status: 'checked' }] } } });
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');
  expect(await numbers(root)).toEqual(drawn);
});

for (const removed of [false, true]) test(`editor persists quiz invalidation before the original source returns (removed=${removed})`, async ({ page }) => {
  await makeDocument(page); await preview(page);
  const root = page.locator('#rendered-document');
  await startAndCheck(root);
  await expect.poll(async () => (await states(page, 'editable:'))[0]?.quiz?.groups[0]?.status).toBe('checked');
  await page.locator('#document-view-edit').click();
  await page.locator('#editor').fill(removed ? '# Quiz removed' : seeded.replace(':answer[a * b]', ':answer[a * b + 0]'));
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await preview(page);
  await expect.poll(async () => (await states(page, 'editable:'))[0]?.quiz).toBeUndefined();
  await page.reload();
  await page.locator('#document-view-edit').click();
  await page.locator('#editor').fill(seeded);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await preview(page);
  await expect(root.getByRole('button', { name: 'Start' })).toBeVisible();
  await expect(root.locator('.active-quiz-status')).not.toHaveText(/Score/);
});

test('shared page persists runtime pruning of an incompatible saved attempt', async ({ page }) => {
  const made = await encodeSharePayload({ title: 'Seeded', text: seeded, format: 'markdown', view: 'rendered', edit: false });
  if (!made.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + made.payload);
  await startAndCheck(page.locator('#read-text'));
  await expect.poll(async () => (await states(page, 'shared:'))[0]?.quiz?.groups[0]?.status).toBe('checked');
  // Simulate a previously stored fingerprint that the current runtime no longer accepts.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('typebridge'); request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction('readerStates', 'readwrite'), store = tx.objectStore('readerStates');
      const rows = store.getAll();
      rows.onsuccess = () => {
        for (const row of rows.result) if (row.id.startsWith('shared:') && row.quiz) {
          row.quiz.groups[0].fingerprint = 'old-runtime-fingerprint'; store.put(row);
        }
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
  await page.reload();
  await expect(page.locator('#read-text').getByRole('button', { name: 'Start' })).toBeVisible();
  await expect.poll(async () => (await states(page, 'shared:'))[0]?.quiz).toBeUndefined();
  await page.reload();
  await expect(page.locator('#read-text').getByRole('button', { name: 'Start' })).toBeVisible();
});

test('shared reader conflict keeps and loads the numeric inputs with the same quiz attempt', async ({ page, context }) => {
  const made = await encodeSharePayload({ title: 'Seeded', text: seeded, format: 'markdown', view: 'rendered', edit: false });
  if (!made.ok) throw new Error('Share encoding failed');
  const url = '/read.html#doc=' + made.payload;
  const other = await context.newPage();
  await page.goto(url);
  await other.goto(url);

  const root = page.locator('#read-text');
  const otherRoot = other.locator('#read-text');
  const status = (reader: Page) => reader.locator('#reader-input-status');
  const price = (reader: Locator) => reader.getByRole('spinbutton', { name: 'Shirt price' });
  const answer = (reader: Locator) => reader.getByRole('textbox', { name: 'Your answer' });
  const conflict = 'Inputs changed in another tab.';
  await expect(status(page)).toContainText('saved locally');
  await expect(status(other)).toContainText('saved locally');

  await price(root).fill('45');
  const firstDraw = await startAndCheck(root);
  await expect(status(page)).toHaveText('Inputs saved on this device.');
  await expect(status(other)).toContainText(conflict);
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');
  expect((await states(page, 'shared:'))[0]).toMatchObject({
    inputs: expect.arrayContaining([['price', 45]]),
    quiz: { groups: [expect.objectContaining({ status: 'checked' })] },
  });

  // The conflicting tab can keep working without replacing the saved attempt.
  await price(otherRoot).fill('55');
  await otherRoot.getByRole('button', { name: 'Start' }).click();
  await answer(otherRoot).fill('17');
  const secondDraw = await numbers(otherRoot);
  expect(await numbers(root)).toEqual(firstDraw);
  expect((await states(page, 'shared:'))[0].quiz?.groups[0]?.status).toBe('checked');
  await expect(status(other)).toContainText(conflict);
  await other.getByRole('button', { name: 'Keep these values' }).click();
  await expect(status(other)).toHaveText('Inputs saved on this device.');
  await expect(status(page)).toContainText(conflict);
  await expect(price(root)).toHaveValue('45');
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');

  await page.getByRole('button', { name: 'Load saved values' }).click();
  await expect(price(root)).toHaveValue('55');
  await expect(answer(root)).toHaveValue('17');
  await expect(answer(root)).toBeEnabled();
  await expect(root.getByRole('button', { name: 'Check' })).toBeVisible();
  expect(await numbers(root)).toEqual(secondDraw);
  expect((await states(page, 'shared:'))[0]).toMatchObject({
    inputs: expect.arrayContaining([['price', 55]]),
    quiz: { groups: [expect.objectContaining({ status: 'started' })] },
  });
});

test('shared reader Reset clears a quiz-only conflict across tabs and reload', async ({ page, context }) => {
  const made = await encodeSharePayload({ title: 'Seeded', text: seeded, format: 'markdown', view: 'rendered', edit: false });
  if (!made.ok) throw new Error('Share encoding failed');
  const url = '/read.html#doc=' + made.payload;
  const saved = 'Inputs saved on this device.';
  const conflict = 'Inputs changed in another tab.';
  const status = (reader: Page) => reader.locator('#reader-input-status');
  const answer = (reader: Page) => reader.locator('#read-text').getByRole('textbox', { name: 'Your answer' });
  const start = (reader: Page) => reader.locator('#read-text').getByRole('button', { name: 'Start' });

  await page.goto(url);
  await start(page).click();
  await answer(page).fill('13');
  await expect(status(page)).toHaveText(saved);
  const [baseline] = await states(page, 'shared:');

  const other = await context.newPage();
  await other.goto(url);
  await expect(answer(other)).toHaveValue('13');

  await answer(page).fill('17');
  await expect(status(page)).toHaveText(saved);
  await expect(status(other)).toContainText(conflict);
  await expect(answer(other)).toHaveValue('13');
  const [updated] = await states(page, 'shared:');
  expect(updated.inputs).toEqual(baseline.inputs);
  expect(updated.quiz).not.toEqual(baseline.quiz);

  await other.locator('#reader-input-reset').click();
  await expect(start(other)).toBeVisible();
  await expect(status(other)).toHaveText(saved);
  await expect(status(page)).toContainText(conflict);
  const [reset] = await states(other, 'shared:');
  expect(reset.inputs).toEqual([]);
  expect(reset.quiz).toBeUndefined();

  await page.reload();
  await expect(start(page)).toBeVisible();
  await start(page).click();
  await expect(answer(page)).toHaveValue('');
});

test('shared reader: an autosave still pending after Keep cannot replace the kept attempt (#525)', async ({ page, context }) => {
  const made = await encodeSharePayload({ title: 'Seeded', text: seeded, format: 'markdown', view: 'rendered', edit: false });
  if (!made.ok) throw new Error('Share encoding failed');
  const url = '/read.html#doc=' + made.payload;
  const saved = 'Inputs saved on this device.';
  const conflict = 'Inputs changed in another tab.';
  const status = (reader: Page) => reader.locator('#reader-input-status');
  const answer = (reader: Page) => reader.locator('#read-text').getByRole('textbox', { name: 'Your answer' });

  // This tab never hears about other tabs' saves, as when its save starts before the notice
  // arrives. Only the revision check inside the IndexedDB transaction can stop it.
  await page.addInitScript(() => {
    const onmessage = Object.getOwnPropertyDescriptor(BroadcastChannel.prototype, 'onmessage')!;
    Object.defineProperty(BroadcastChannel.prototype, 'onmessage', { ...onmessage, set(this: BroadcastChannel, handler) {
      if (this.name !== 'typebridge-reader-inputs.v1') onmessage.set!.call(this, handler);
    } });
  });
  await page.goto(url);
  await page.locator('#read-text').getByRole('button', { name: 'Start' }).click();
  await answer(page).fill('13');
  await expect(status(page)).toHaveText(saved);
  const other = await context.newPage();
  await other.goto(url);
  await expect(answer(other)).toHaveValue('13');

  await answer(page).fill('17');
  await expect(status(other)).toContainText(conflict);
  await expect(status(page)).toHaveText(saved);
  await answer(other).fill('19');
  const [before] = await states(page, 'shared:');

  // The clock is shared by both tabs: this tab's debounced save stays queued until released.
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await answer(page).fill('23');
  await expect(status(page)).toHaveText('Saving inputs…');
  await other.getByRole('button', { name: 'Keep these values' }).click();
  await expect(status(other)).toHaveText(saved);
  const [kept] = await states(other, 'shared:');
  expect(kept.revision).toBe(before.revision + 1);
  expect(kept.quiz).not.toEqual(before.quiz);
  await expect(status(page)).toHaveText('Saving inputs…');

  // Release it. The conflict is reported only after the refused transaction has finished.
  await page.clock.runFor(1000);
  await expect(status(page)).toContainText(conflict);
  await expect(answer(page)).toHaveValue('23');
  await expect(status(other)).toHaveText(saved);
  expect(await states(page, 'shared:')).toEqual([kept]);
  await page.reload();
  await expect(answer(page)).toHaveValue('19');
  expect(await states(page, 'shared:')).toEqual([kept]);
});

/** Two Rendered windows of one saved document: `saved` holds the stored checked attempt, `stale` a refused draft. */
async function conflictingEditors(page: Page, context: BrowserContext) {
  await makeDocument(page);
  const id = await currentDocumentId(page);
  const saved = await context.newPage(), stale = await context.newPage();
  for (const editor of [saved, stale]) {
    await editor.goto('/editor.html?doc=' + id + '&mode=view');
    await expect(editor.locator('#editor')).toHaveValue(seeded);
    await preview(editor);
    await expect(editor.locator('#editable-input-status')).toHaveText('Inputs are saved separately from source.');
  }
  await saved.getByRole('spinbutton', { name: 'Shirt price' }).fill('45');
  const drawn = await startAndCheck(saved.locator('#rendered-document'));
  await expect.poll(async () => (await states(saved, 'editable:'))[0]?.quiz?.groups[0]?.status).toBe('checked');
  await expect(saved.locator('#editable-input-status')).toHaveText('Inputs saved on this device.');
  const [stored] = await states(saved, 'editable:');
  expect(stored.inputs).toContainEqual(['price', 45]);

  const root = stale.locator('#rendered-document');
  await stale.getByRole('spinbutton', { name: 'Shirt price' }).fill('55');
  await root.getByRole('button', { name: 'Start' }).click();
  await root.getByRole('textbox', { name: 'Your answer' }).fill('17');
  await expect(stale.locator('#editable-input-status')).toContainText('Saved inputs changed');
  return { stale, root, drawn, stored };
}

test('editor conflict keeps this window\'s attempt until Load brings the saved numbers and attempt together (#525)', async ({ page, context }) => {
  const { stale, root, drawn, stored } = await conflictingEditors(page, context);
  const price = stale.getByRole('spinbutton', { name: 'Shirt price' });
  const answer = root.getByRole('textbox', { name: 'Your answer' });
  await expect(price).toHaveValue('55');
  await expect(answer).toHaveValue('17');
  await expect(root.getByRole('button', { name: 'Check' })).toBeVisible();
  expect(await states(stale, 'editable:')).toEqual([stored]);

  await stale.locator('#editable-input-load').click();
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');
  await expect(price).toHaveValue('45');
  await expect(answer).toHaveValue(String(drawn[1]! * drawn[2]!));
  await expect(answer).toBeDisabled();
  expect(await numbers(root)).toEqual(drawn);

  // Saving works again from the loaded revision, and the refused draft never reached storage.
  await expect(stale.locator('#editable-input-status')).toHaveText('Inputs are saved separately from source.');
  await price.fill('60');
  await expect(stale.locator('#editable-input-status')).toHaveText('Inputs saved on this device.');
  const [next] = await states(stale, 'editable:');
  expect(next.revision).toBe(stored.revision + 1);
  expect(next.inputs).toContainEqual(['price', 60]);
  expect(next.quiz).toEqual(stored.quiz);
});

test('editor Reset under a conflict clears only this window; Load still brings the saved attempt (#525)', async ({ page, context }) => {
  const { stale, root, drawn, stored } = await conflictingEditors(page, context);
  await stale.clock.install();
  await stale.clock.pauseAt(new Date(Date.now() + 1000));
  await stale.locator('#editable-input-reset').click();
  await expect(root.getByRole('button', { name: 'Start' })).toBeVisible();
  await expect(stale.getByRole('spinbutton', { name: 'Shirt price' })).toHaveValue('40');
  await stale.clock.runFor(1000);
  await expect(stale.locator('#editable-input-status')).toContainText('Saved inputs changed');
  expect(await states(stale, 'editable:')).toEqual([stored]);
  await stale.clock.resume();

  await stale.locator('#editable-input-load').click();
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');
  await expect(stale.getByRole('spinbutton', { name: 'Shirt price' })).toHaveValue('45');
  expect(await numbers(root)).toEqual(drawn);
  expect(await states(stale, 'editable:')).toEqual([stored]);
});

test('Private session rolls back an in-flight quiz-only shared-reader write (#525)', async ({ page }) => {
  const made = await encodeSharePayload({ title: 'Seeded privacy race', text: seeded, format: 'markdown', view: 'rendered', edit: false });
  if (!made.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + made.payload);
  const root = page.locator('#read-text');
  const status = page.locator('#reader-input-status');
  await root.getByRole('button', { name: 'Start' }).click();
  await expect(status).toHaveText('Inputs saved on this device.');
  const drawn = await numbers(root);
  const [baseline] = await states(page, 'shared:');
  expect(baseline.quiz?.groups[0]).toMatchObject({ status: 'started' });

  // Flip the real preference after put succeeds but before the transaction can commit.
  // Numeric inputs are already saved: only answers/check status change in this write.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.call(this, value, key);
      if (this.name === 'readerStates' && value?.id?.startsWith('shared:') && value.quiz?.groups[0]?.status === 'checked') {
        request.addEventListener('success', () => {
          localStorage.setItem('typebridge.autosave.v1', 'off');
          (window as unknown as { quizWriteWentPrivate: boolean }).quizWriteWentPrivate = true;
          IDBObjectStore.prototype.put = put;
        }, { once: true });
      }
      return request;
    };
  });
  await root.getByRole('textbox', { name: 'Your answer' }).fill(String(drawn[1]! * drawn[2]!));
  await root.getByRole('group', { name: 'Question 2' }).getByRole('radio', { name: '11' }).check();
  await root.getByRole('button', { name: 'Check' }).click();
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 2 of 2');
  await expect.poll(() => page.evaluate(() => (window as unknown as { quizWriteWentPrivate?: boolean }).quizWriteWentPrivate)).toBe(true);
  await expect(status).not.toContainText('Saving');
  expect(await numbers(root)).toEqual(drawn);
  expect(await states(page, 'shared:')).toEqual([baseline]);

  // Private reload does not hydrate the old attempt or commit the checked private one.
  await page.reload();
  await expect(root.getByRole('button', { name: 'Start' })).toBeVisible();
  expect(await states(page, 'shared:')).toEqual([baseline]);
  await page.evaluate(() => localStorage.setItem('typebridge.autosave.v1', 'on'));
  await page.reload();
  await expect(root.getByRole('button', { name: 'Check' })).toBeVisible();
  await expect(root.getByRole('textbox', { name: 'Your answer' })).toHaveValue('');
  await expect(root.getByRole('group', { name: 'Question 2' }).getByRole('radio', { name: '11' })).not.toBeChecked();
  expect(await numbers(root)).toEqual(drawn);
  expect(await states(page, 'shared:')).toEqual([baseline]);
});

test('removing a shared link discards a queued quiz-only update (#525)', async ({ page, context }) => {
  const title = 'Seeded removal race';
  const made = await encodeSharePayload({ title, text: seeded, format: 'markdown', view: 'rendered', edit: false });
  if (!made.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + made.payload);
  const root = page.locator('#read-text');
  const status = page.locator('#reader-input-status');
  await root.getByRole('button', { name: 'Start' }).click();
  await expect(status).toHaveText('Inputs saved on this device.');
  const drawn = await numbers(root);
  const [baseline] = await states(page, 'shared:');
  expect(baseline.quiz?.groups[0]).toMatchObject({ status: 'started' });

  const editor = await context.newPage();
  await editor.goto('/editor.html');
  await expect(editor.locator('#editor')).toBeEnabled();
  await editor.locator('#doc-menu-open').click();
  await editor.getByText('Shared with me', { exact: true }).click();
  await editor.locator('#shared-library .shared-actions > summary').click();
  await editor.getByRole('button', { name: 'Remove shared document ' + title, exact: true }).click();
  const dialog = editor.getByRole('dialog', { name: 'Remove received link?', exact: true });

  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  const answer = root.getByRole('textbox', { name: 'Your answer' });
  await answer.fill(String(drawn[1]! * drawn[2]!));
  await expect(status).toHaveText('Saving inputs…');
  expect(await states(page, 'shared:')).toEqual([baseline]);

  await dialog.getByRole('button', { name: 'Remove link', exact: true }).click();
  await expect(status).toContainText('temporary');
  await page.clock.runFor(1000);
  expect(await states(page, 'shared:')).toEqual([]);
  expect(await numbers(root)).toEqual(drawn);
  await expect(answer).toHaveValue(String(drawn[1]! * drawn[2]!));
  await page.reload();
  await expect(root.getByRole('button', { name: 'Start' })).toBeVisible();
  expect(await states(page, 'shared:')).toEqual([]);
});
