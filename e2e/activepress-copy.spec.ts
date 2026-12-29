import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { exportAction, fillHostEditor, openDocuments, setPrivateSession } from './settings-helpers';

// Export… → Copy for ActivePress (#508): the whole Markdown document as one active-md block.
const source = '# Trip\n\n```calc\ninput days = 3 in 1..14\ntotal = days * 120\n```\n\n:slider[Days]{input=days step=1}\n\n:value[total]\n';
const block = (text: string) => `\`\`\`\`active-md\n${text}\n\`\`\`\``;

const confirmation = (scope: Page | FrameLocator) => scope.getByRole('dialog', { name: 'Copy for ActivePress', exact: true });

/** Records clipboard writes in every frame, or refuses them. */
async function stubClipboard(page: Page, refuse = false): Promise<void> {
  await page.addInitScript((refused) => {
    const writes: string[] = [];
    Object.defineProperty(window, 'clipboardWrites', { value: writes });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { if (refused) throw new DOMException('Refused', 'NotAllowedError'); writes.push(text); } } });
  }, refuse);
}
const writes = (page: Page) => page.evaluate(() => (window as unknown as { clipboardWrites: string[] }).clipboardWrites);

async function markdown(page: Page): Promise<void> {
  await openDocuments(page);
  await page.locator('#document-format').selectOption('markdown');
  await page.locator('#doc-menu-open').click();
  await expect(page.locator('#doc-menu')).toBeHidden();
}

async function writeMarkdown(page: Page, text: string): Promise<void> {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill(text);
  await markdown(page);
}

test('copies unsaved Markdown after a confirmation, without its title', async ({ page }) => {
  await stubClipboard(page);
  await writeMarkdown(page, source);
  await page.locator('#draft-title').fill('Not in the block');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await page.locator('#editor').fill(source + 'Not saved yet');
  await exportAction(page, '#export-activepress');
  const dialog = confirmation(page);
  await expect(dialog).toContainText(`${Buffer.byteLength(source + 'Not saved yet')} bytes of Markdown`);
  await expect(dialog).toContainText('Current input values and quiz attempts stay here');
  await expect(page.locator('#activepress-quiz-warning')).toHaveCount(0);
  // Nothing is copied before the explicit action.
  expect(await writes(page)).toEqual([]);
  await dialog.getByRole('button', { name: 'Copy block' }).click();
  await expect(page.locator('#status-line')).toContainText('Copied. Paste on a blank line in an ActivePress lesson or site page, then preview.');
  expect(await writes(page)).toEqual([block(source + 'Not saved yet')]);
  await expect(page.locator('#doc-menu-open')).toBeFocused();
});

test('from Preview the block has the author’s values, not the changed ones', async ({ page }) => {
  await stubClipboard(page);
  await writeMarkdown(page, source);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await page.locator('#document-view-preview').click();
  await page.locator('#rendered-document').getByRole('slider', { name: 'Days' }).fill('10');
  await expect(page.locator('#rendered-document output[data-active-value="total"]')).toHaveText(/1.?200/);
  await exportAction(page, '#export-activepress');
  await confirmation(page).getByRole('button', { name: 'Copy block' }).click();
  await expect.poll(() => writes(page)).toEqual([block(source)]);
});

test('works from the keyboard alone, and Escape copies nothing', async ({ page }) => {
  await stubClipboard(page);
  await writeMarkdown(page, source);
  const open = async (): Promise<void> => {
    await page.locator('#doc-menu-open').focus();
    await page.keyboard.press('Enter');
    await page.locator('#export-open').focus();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByRole('menuitem', { name: 'Copy for ActivePress' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(confirmation(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
  };
  await open();
  await page.keyboard.press('Escape');
  await expect(confirmation(page)).toHaveCount(0);
  await expect(page.locator('#doc-menu-open')).toBeFocused();
  expect(await writes(page)).toEqual([]);
  await open();
  await page.keyboard.press('Tab');
  await expect(confirmation(page).getByRole('button', { name: 'Copy block' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => writes(page)).toEqual([block(source)]);
  await expect(page.locator('#doc-menu-open')).toBeFocused();
});

test('a refused clipboard shows the exact block selected, and never says it was copied', async ({ page }) => {
  await stubClipboard(page, true);
  await writeMarkdown(page, source);
  await exportAction(page, '#export-activepress');
  await confirmation(page).getByRole('button', { name: 'Copy block' }).click();
  const field = page.locator('#activepress-block');
  await expect(field).toHaveValue(block(source));
  await expect(field).toBeFocused();
  expect(await field.evaluate((element: HTMLTextAreaElement) => element.selectionEnd - element.selectionStart)).toBe(block(source).length);
  await expect(page.locator('#status-line')).not.toContainText('Copied');
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(page.locator('#doc-menu-open')).toBeFocused();
});

test('in Private session it copies without a request or a write to storage', async ({ page }) => {
  await stubClipboard(page);
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await setPrivateSession(page, true);
  await page.locator('#editor').fill(source);
  // Edit's own check of the new Markdown loads its worker after a short pause; let it end first.
  const checked = page.waitForEvent('worker').then((worker) => worker.waitForEvent('close'));
  await markdown(page);
  await checked;
  const stored = () => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  const before = await stored();
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await exportAction(page, '#export-activepress');
  await confirmation(page).getByRole('button', { name: 'Copy block' }).click();
  await expect.poll(() => writes(page)).toEqual([block(source)]);
  expect(requests).toEqual([]);
  expect(await stored()).toBe(before);
});

test('a quiz can be copied after a warning; a question in a code sample is not a quiz', async ({ page }) => {
  await stubClipboard(page);
  const quiz = await readFile('docs/examples/quick-quiz.md', 'utf8');
  await writeMarkdown(page, quiz);
  await exportAction(page, '#export-activepress');
  await expect(page.locator('#activepress-quiz-warning')).toContainText('ActivePress cannot check answers');
  await confirmation(page).getByRole('button', { name: 'Copy block' }).click();
  await expect.poll(() => writes(page)).toEqual([block(quiz)]);
  await page.locator('#editor').fill('How to ask:\n\n```text\n:::question{type=number}\n:::\n```');
  await exportAction(page, '#export-activepress');
  await expect(confirmation(page)).toBeVisible();
  await expect(page.locator('#activepress-quiz-warning')).toHaveCount(0);
});

test('says that it is checking a document that may have a quiz', async ({ page }) => {
  await stubClipboard(page);
  // Holds every worker's answers until released, within the 10 s that a check may take to start.
  await page.addInitScript(() => {
    let held: (() => void)[] | undefined = [];
    Worker.prototype.addEventListener = function (this: Worker, type: string, listener: EventListenerOrEventListenerObject) {
      EventTarget.prototype.addEventListener.call(this, type, (event) => {
        const run = (): void => { if (typeof listener === 'function') listener.call(this, event); else listener.handleEvent(event); };
        if (held && type === 'message') held.push(run); else run();
      });
    };
    // The shared render client registers replies with the native onmessage property.
    const onmessage = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage')!;
    Object.defineProperty(Worker.prototype, 'onmessage', {
      ...onmessage,
      set(this: Worker, listener: Worker['onmessage']) {
        onmessage.set!.call(this, typeof listener === 'function' ? (event: MessageEvent) => {
          const run = (): void => { listener.call(this, event); };
          if (held) held.push(run); else run();
        } : listener);
      },
    });
    (window as unknown as { releaseWorkers: () => void }).releaseWorkers = () => { const waiting = held ?? []; held = undefined; for (const run of waiting) run(); };
  });
  await writeMarkdown(page, await readFile('docs/examples/quick-quiz.md', 'utf8'));
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await exportAction(page, '#export-activepress');
  await expect(page.locator('#status-line')).toContainText('Checking the document…');
  await expect(confirmation(page)).toHaveCount(0);
  await page.evaluate(() => { (window as unknown as { releaseWorkers: () => void }).releaseWorkers(); });
  await expect(page.locator('#activepress-quiz-warning')).toBeVisible();
  await confirmation(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#status-line')).toContainText('Check finished.');
  expect(await writes(page)).toEqual([]);
  // A failed checker must finish the attempt without claiming a successful check.
  await page.evaluate(() => {
    Object.defineProperty(window, 'Worker', { value: function () { throw new DOMException('Blocked', 'NotSupportedError'); } });
  });
  await exportAction(page, '#export-activepress');
  await expect(page.locator('#activepress-quiz-warning')).toBeVisible();
  await confirmation(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#status-line')).toContainText('Check finished.');
  expect(await writes(page)).toEqual([]);
});

test('says why plain text, an empty document and a too large one cannot be copied', async ({ page }) => {
  await stubClipboard(page);
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill('Plain words');
  const item = page.getByRole('menuitem', { name: 'Copy for ActivePress' });
  await openDocuments(page);
  await page.locator('#export-open').click();
  await expect(item).toBeDisabled();
  await expect(item).toHaveAccessibleDescription('For Markdown documents. Choose Format: Markdown first.');
  await page.locator('#doc-menu-open').click();
  await markdown(page);
  await page.locator('#editor').fill('');
  await openDocuments(page);
  await page.locator('#export-open').click();
  await expect(item).toBeDisabled();
  await expect(item).toHaveAccessibleDescription('The document is empty.');
  await page.locator('#doc-menu-open').click();
  await page.locator('#editor').fill('a'.repeat(131_073));
  await exportAction(page, '#export-activepress');
  await expect(confirmation(page)).toContainText('at most 131,072 (128 KiB)');
  await confirmation(page).getByRole('button', { name: 'Close' }).click();
  expect(await writes(page)).toEqual([]);
});

test('each editor window copies its own document', async ({ page }) => {
  await stubClipboard(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'New window', exact: true }).click();
  await expect(page.frameLocator('.host-window[data-window-id="w2"] iframe').locator('#editor')).toBeEnabled();
  await page.getByRole('button', { name: 'Tile side by side' }).click();
  for (const [id, text] of [['main', 'First window'], ['w2', 'Second window']] as const) {
    const frame = page.frameLocator(`.host-window[data-window-id="${id}"] iframe`);
    await expect(frame.locator('#editor')).toBeEnabled();
    await fillHostEditor(frame, text);
    await frame.locator('#doc-menu-open').click();
    await frame.locator('#document-format').selectOption('markdown');
    await frame.locator('#export-open').click();
    await frame.locator('#export-activepress').click();
    await confirmation(frame).getByRole('button', { name: 'Copy block' }).click();
    await expect(frame.locator('#status-line')).toContainText('Copied. Paste on a blank line');
    const copied = await page.locator(`.host-window[data-window-id="${id}"] iframe`).evaluate((element: HTMLIFrameElement) => (element.contentWindow as unknown as { clipboardWrites: string[] }).clipboardWrites);
    expect(copied).toEqual([block(text)]);
  }
});
