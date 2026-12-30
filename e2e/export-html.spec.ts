import { expect, test, type Browser, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { DATA_SLOT, INPUTS_MARKER } from '../src/standalone/document';
import { documentAction, setAutosave } from './settings-helpers';

// Documents → Export as interactive HTML (#386): one self-contained file that works offline.
const source = '# Offline quote\n\n```calc\ninput x = 2 in 0..10\ny = x * 3\n```\n\n:slider[Amount]{input=x step=1}\n\nResult: :value[y]\n\n$y={{y}}$\n\n```text\n</script><script>window.pwned=1</script>\n```';

async function writeMarkdown(page: Page, title: string, text: string): Promise<void> {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await page.locator('#draft-title').fill(title);
  await field.fill(text);
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('markdown');
  await page.locator('#doc-menu-open').click();
}

const DATA = /<script id="standalone-data" type="application\/octet-stream">([^<]+)<\/script>/;
const payload = (html: string) => JSON.parse(Buffer.from(html.match(DATA)![1]!, 'base64').toString('utf8'));
const exportDialog = (page: Page) => page.getByRole('dialog', { name: 'Export interactive HTML', exact: true });

async function preview(page: Page): Promise<void> {
  await page.locator('#document-view-preview').click();
  await expect(page.locator('#rendered-document .active-doc')).toBeVisible();
}

/** Press Export in the open dialog and keep the downloaded file. */
async function confirmExport(page: Page, file: string): Promise<string> {
  const downloading = page.waitForEvent('download');
  await exportDialog(page).getByRole('button', { name: 'Export', exact: true }).click();
  await (await downloading).saveAs(file);
  return readFile(file, 'utf8');
}

/** An exported file opened from disk with networking off. */
async function openOffline(browser: Browser, file: string) {
  const context = await browser.newContext({ offline: true, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto(pathToFileURL(file).href);
  return { context, page };
}

test('exports the current document as one HTML file that works offline from disk', async ({ page, browser }, testInfo) => {
  await writeMarkdown(page, 'Offline quote', source);
  await documentAction(page, '#export-html');
  // Preview was never opened, so there are no current values to offer; the author's are explained.
  await expect(exportDialog(page).getByLabel('Author’s values')).toBeChecked();
  await expect(exportDialog(page).getByLabel('Current values')).toBeDisabled();
  await expect(exportDialog(page)).toContainText('open Preview to load them before exporting');
  const downloading = page.waitForEvent('download');
  await exportDialog(page).getByRole('button', { name: 'Export', exact: true }).click();
  const download = await downloading;
  // WebKit replaces the space in a suggested file name with an underscore.
  expect(download.suggestedFilename()).toMatch(/^Offline[ _]quote\.html$/);
  await expect(page.locator('#status-line')).toContainText('Interactive HTML exported');
  const file = testInfo.outputPath('export.html');
  await download.saveAs(file);
  const html = await readFile(file, 'utf8');
  expect(payload(html)).toEqual({ title: 'Offline quote', text: source, format: 'markdown' });
  expect(html).not.toContain('TYPEBRIDGE_STANDALONE_DATA_V1');

  // Open the downloaded file with networking off: the controls and math still work.
  // An empty storage state: Firefox cannot apply the suite's seeded origin storage while offline.
  const offline = await browser.newContext({ offline: true, storageState: { cookies: [], origins: [] } });
  const requests: string[] = [];
  offline.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  const opened = await offline.newPage();
  await opened.goto(pathToFileURL(file).href);
  await expect(opened.locator('#title')).toHaveText('Offline quote');
  await expect(opened.locator('output[data-active-value="y"]')).toHaveText('6');
  await opened.getByRole('slider', { name: 'Amount' }).fill('7');
  await expect(opened.locator('output[data-active-value="y"]')).toHaveText('21');
  await expect(opened.locator('math mn')).toHaveText('21');
  expect(await opened.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
  expect(requests).toEqual([]);
  await offline.close();
});

test('current values go into the file only when chosen, and Reset returns to the author’s', async ({ page, browser }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await writeMarkdown(page, 'Quote', source);
  await preview(page);
  await page.getByRole('slider', { name: 'Amount' }).fill('7');
  await expect(page.locator('#rendered-document output[data-active-value="y"]')).toHaveText('21');

  let downloads = 0;
  page.on('download', () => { downloads++; });
  const dialog = exportDialog(page);
  await documentAction(page, '#export-html');
  const author = dialog.getByLabel('Author’s values'), current = dialog.getByLabel('Current values');
  await expect(author).toBeChecked();
  await expect(dialog).toContainText('without your 1 current parameter');
  await expect(dialog.getByText('Included parameters')).toBeHidden();
  await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#doc-menu-open')).toBeFocused();
  await expect(page.locator('#export-html')).toBeEnabled();
  expect(downloads).toBe(0);

  await documentAction(page, '#export-html');
  const defaults = await confirmExport(page, testInfo.outputPath('author.html'));
  expect(payload(defaults)).toEqual({ title: 'Quote', text: source, format: 'markdown' });

  await documentAction(page, '#export-html');
  await expect(author).toBeChecked();
  await current.check();
  await expect(dialog).toContainText('and your 1 current parameter. Anyone with the file can read them.');
  await dialog.getByText('Included parameters').click();
  await expect(dialog.getByText('x = 7', { exact: true })).toBeVisible();
  // The chosen radio is the group's one tab stop, so focus stays inside the dialog.
  await current.focus(); await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeFocused();
  const file = testInfo.outputPath('current.html');
  const html = await confirmExport(page, file);
  await expect(page.locator('#status-line')).toContainText('Interactive HTML exported with current values');
  expect(payload(html)).toEqual({ title: 'Quote', text: source, format: 'markdown', inputs: { version: 1, values: [['x', 7]] } });

  const opened = await openOffline(browser, file);
  await expect(opened.page.locator('output[data-active-value="y"]')).toHaveText('21');
  await expect(opened.page.getByRole('slider', { name: 'Amount' })).toHaveValue('7');
  await opened.page.getByRole('button', { name: 'Reset inputs' }).click();
  await expect(opened.page.locator('output[data-active-value="y"]')).toHaveText('6');
  await opened.context.close();

  // Values are checked again on opening: damaged ones give the author's values and a notice.
  const damaged = Buffer.from(JSON.stringify({ ...payload(html), inputs: { version: 1, values: [['x', 'seven']] } })).toString('base64');
  await writeFile(file, html.replace(DATA, tag => tag.replace(/>[^<]+</, `>${damaged}<`)));
  const checked = await openOffline(browser, file);
  await expect(checked.page.locator('#status')).toContainText('It starts with the author’s values.');
  await expect(checked.page.locator('output[data-active-value="y"]')).toHaveText('6');
  await checked.context.close();
});

test('a private document can export its current values, also after returning to Edit', async ({ page }, testInfo) => {
  await writeMarkdown(page, 'Private quote', source);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await setAutosave(page, false);
  await preview(page);
  await page.getByRole('slider', { name: 'Amount' }).fill('5');
  await expect(page.locator('#rendered-document output[data-active-value="y"]')).toHaveText('15');
  await page.locator('#document-view-edit').click();
  await documentAction(page, '#export-html');
  await exportDialog(page).getByLabel('Current values').check();
  expect(payload(await confirmExport(page, testInfo.outputPath('private.html')))).toMatchObject({ inputs: { version: 1, values: [['x', 5]] } });
  // Values of an edited source are no longer current for it.
  await page.locator('#editor').fill(source + '\n\nMore');
  await documentAction(page, '#export-html');
  await expect(exportDialog(page).getByLabel('Current values')).toBeDisabled();
});

test('quiz attempts go with the current values and Reset starts them over', async ({ page, browser }, testInfo) => {
  await writeMarkdown(page, 'Quiz', '# Quiz\n\n:::question{type=number}\n2 + 2?\n\n:answer[4]\n:::\n\n::quiz-submit[Check]\n');
  await preview(page);
  const root = page.locator('#rendered-document');
  await root.getByRole('button', { name: 'Start' }).click();
  await root.getByRole('textbox', { name: 'Your answer' }).fill('4');
  await root.getByRole('button', { name: 'Check' }).click();
  await expect(root.locator('.active-quiz-status')).toHaveText('Score: 1 of 1');
  await documentAction(page, '#export-html');
  await expect(exportDialog(page)).toContainText('fresh quizzes, without your current quiz answers and results');
  await exportDialog(page).getByLabel('Current values').check();
  const file = testInfo.outputPath('quiz.html');
  expect(payload(await confirmExport(page, file))).toMatchObject({ quiz: { version: 1, groups: [{ status: 'checked' }] } });
  const { context, page: opened } = await openOffline(browser, file);
  await expect(opened.locator('.active-quiz-status')).toHaveText('Score: 1 of 1');
  await opened.getByRole('button', { name: 'Reset inputs' }).click();
  await expect(opened.getByRole('button', { name: 'Start' })).toBeVisible();
  await context.close();
});

test('a quiz started with an older value names it in Share and in the export (#598)', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await writeMarkdown(page, 'Older value', source + '\n\n:::question{type=number}\nWhat is three times :value[x]?\n\n:answer[y]\n:::\n\n::quiz-submit[Check]\n');
  await preview(page);
  const root = page.locator('#rendered-document');
  await root.getByRole('button', { name: 'Start' }).click();
  await root.getByRole('textbox', { name: 'Your answer' }).fill('6');

  // Nothing older yet: the quiz has the current value.
  const share = page.getByRole('dialog', { name: 'Share link', exact: true });
  await page.locator('#share-open').click();
  await share.getByLabel('Include current parameters').check();
  await expect(share.locator('#share-inputs-summary')).toHaveText('Readers start with your 1 current parameter and current quiz answers and results.');
  await page.keyboard.press('Escape');

  await root.getByRole('slider', { name: 'Amount' }).fill('7');
  await page.locator('#share-open').click();
  await expect(share.locator('#share-inputs-summary')).not.toContainText('older');
  await share.getByLabel('Include current parameters').check();
  await expect(share.locator('#share-inputs-summary')).toContainText('Started quizzes keep their older x = 2.');
  // Copy link stays on a phone screen without scrolling (#351).
  await expect(share.locator('#share-copy')).toBeEnabled();
  const copy = (await share.locator('#share-copy').boundingBox())!;
  expect(copy.y + copy.height).toBeLessThanOrEqual(568);
  await page.keyboard.press('Escape');

  await documentAction(page, '#export-html');
  const dialog = exportDialog(page);
  // The closed list of included parameters names it already, so only the visible summary is checked.
  await expect(dialog.locator('#export-values-summary')).not.toContainText('older');
  await expect(dialog.getByText('x = 2 (older value, kept by a started quiz)')).toBeHidden();
  await dialog.getByLabel('Current values').check();
  await expect(dialog).toContainText('Started quizzes keep their older x = 2.');
  await dialog.getByText('Included parameters').click();
  await expect(dialog.getByText('x = 2 (older value, kept by a started quiz)')).toBeVisible();
  // The older value stays in the file: the quiz is graded with it.
  expect(payload(await confirmExport(page, testInfo.outputPath('older-value.html')))).toMatchObject({
    inputs: { values: [['x', 7]] }, quiz: { groups: [{ status: 'started', inputs: [['x', 2]] }] },
  });
});

test.describe('with the offline service worker', () => {
  // The suite blocks service workers by default (#683); this case needs the real one.
  test.use({ serviceWorkers: 'allow' });
  test('an older cached viewer stays until its replacement has arrived (#598)', async ({ page }, testInfo) => {
    await page.goto('/editor.html');
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>(resolve => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }));
      }
    });
    await writeMarkdown(page, 'Cached viewer', source);
    await preview(page);
    await page.getByRole('slider', { name: 'Amount' }).fill('7');
    await expect(page.locator('#rendered-document output[data-active-value="y"]')).toHaveText('21');
    await page.evaluate(async older => {
      const name = (await caches.keys()).find(key => key.startsWith('typebridge-'))!;
      await (await caches.open(name)).put('/standalone-template.html', new Response(older, { headers: { 'content-type': 'text/html' } }));
    }, '<html>' + DATA_SLOT + '</html>');
    /** Cached viewers by address, and whether each takes current values. */
    const cached = () => page.evaluate(async marker => {
      const found: [string, boolean][] = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) if (request.url.includes('standalone-template')) {
          found.push([request.url.slice(location.origin.length), (await (await cache.match(request))!.text()).includes(marker)]);
        }
      }
      return found;
    }, INPUTS_MARKER);

    // Offline for the replacement only: the service worker answers for the cached viewer either way.
    await page.evaluate(() => {
      const online = window.fetch;
      window.fetch = (input, init) => (String(input).includes('?fresh') ? Promise.reject(new TypeError('Offline')) : online(input, init));
      window.addEventListener('test-online', () => { window.fetch = online; }, { once: true });
    });
    await documentAction(page, '#export-html');
    await exportDialog(page).getByLabel('Current values').check();
    await exportDialog(page).getByRole('button', { name: 'Export', exact: true }).click();
    await expect(page.locator('#status-line')).toContainText('the viewer could not be loaded. Connect to the internet');
    expect(await cached()).toEqual([['/standalone-template.html', false]]);
    // The author's values still export offline with it.
    await documentAction(page, '#export-html');
    expect(payload(await confirmExport(page, testInfo.outputPath('offline.html')))).not.toHaveProperty('inputs');

    await page.evaluate(() => window.dispatchEvent(new Event('test-online')));
    // The download can succeed while replacing the canonical cache entry fails.
    await page.evaluate(() => {
      const put = Cache.prototype.put;
      Cache.prototype.put = function (request, response) {
        if (request === '/standalone-template.html') return Promise.reject(new DOMException('Cache full', 'QuotaExceededError'));
        return put.call(this, request, response);
      };
      window.addEventListener('test-cache-writable', () => { Cache.prototype.put = put; }, { once: true });
    });
    await documentAction(page, '#export-html');
    await exportDialog(page).getByLabel('Current values').check();
    expect(payload(await confirmExport(page, testInfo.outputPath('cache-write-failed.html')))).toMatchObject({ inputs: { values: [['x', 7]] } });
    expect(await cached()).toEqual([['/standalone-template.html', false]]);
    await documentAction(page, '#export-html');
    expect(payload(await confirmExport(page, testInfo.outputPath('fallback.html')))).not.toHaveProperty('inputs');

    await page.evaluate(() => window.dispatchEvent(new Event('test-cache-writable')));
    await documentAction(page, '#export-html');
    await exportDialog(page).getByLabel('Current values').check();
    expect(payload(await confirmExport(page, testInfo.outputPath('refreshed.html')))).toMatchObject({ inputs: { values: [['x', 7]] } });
    expect(await cached()).toEqual([['/standalone-template.html', true]]);
  });
});

test('a document without inputs is exported in one step', async ({ page }) => {
  await writeMarkdown(page, 'Notes', '# Notes\n\ninput your name here');
  for (const view of ['edit', 'preview'] as const) {
    if (view === 'preview') await preview(page);
    const downloading = page.waitForEvent('download');
    await documentAction(page, '#export-html');
    await downloading;
    await expect(exportDialog(page)).toHaveCount(0);
  }
});

test('values entered in Preview before the first save commits can still be exported (#599)', async ({ page }, testInfo) => {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.clock.install({ time: new Date('2026-11-17T05:00:00Z') });
  await page.clock.pauseAt(new Date('2026-11-17T05:00:01Z'));
  // Hold the first save: it starts 300 ms after the edit and then waits five more seconds, so
  // Preview opens on a document with no saved row yet and the save commits while it is shown.
  await page.evaluate(() => { (window as unknown as { __typebridgeDelayPersistMs: number }).__typebridgeDelayPersistMs = 5000; });
  await page.locator('#draft-title').fill('Before the first save');
  await page.locator('#editor').fill(source);
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('markdown');
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-view-preview').click();
  await page.clock.runFor(150);
  await page.getByRole('slider', { name: 'Amount' }).fill('7');
  await expect(page.locator('#rendered-document output[data-active-value="y"]')).toHaveText('21');
  await expect(page.locator('#save-indicator')).not.toHaveText('Saved');
  await page.clock.runFor(6000);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await page.clock.resume();

  await documentAction(page, '#export-html');
  // Before #594 the values were unavailable here, so the next step waited until the test timed out.
  await expect(exportDialog(page).getByLabel('Current values')).toBeEnabled();
  await exportDialog(page).getByLabel('Current values').check();
  expect(payload(await confirmExport(page, testInfo.outputPath('before-first-save.html')))).toMatchObject({ inputs: { values: [['x', 7]] } });
});

test.describe('without the viewer', () => {
  // The offline service worker would fetch the template itself, outside page.route.
  test.use({ serviceWorkers: 'block' });
  test('values that an open Preview cannot give are explained without asking to open it (#598)', async ({ page }) => {
    await page.route('**/assets/active-renderer-*.js', route => route.abort());
    await writeMarkdown(page, 'No values', source);
    await page.locator('#document-view-preview').click();
    await expect(page.locator('#rendered-document')).toContainText('Could not render this document');
    await documentAction(page, '#export-html');
    await expect(exportDialog(page)).toContainText('Preview is still loading or could not read them.');
    await expect(exportDialog(page)).not.toContainText('open Preview');
    await page.keyboard.press('Escape');
    await page.locator('#share-open').click();
    await expect(page.locator('#share-inputs-summary')).toContainText('Preview is still loading or could not read them.');
  });

  test('a missing viewer explains itself and downloads nothing', async ({ page }) => {
    await writeMarkdown(page, 'No viewer', '# No viewer');
    await page.route('**/standalone-template.html', route => route.abort());
    let downloads = 0;
    page.on('download', () => { downloads++; });
    await documentAction(page, '#export-html');
    await expect(page.locator('#status-line')).toContainText('Could not export interactive HTML: the viewer could not be loaded.');
    await expect(page.locator('#export-html')).toBeEnabled();
    expect(downloads).toBe(0);
  });

  test('a page that is not the viewer is reported as a viewer problem, not a size problem (#399 review)', async ({ page }) => {
    await writeMarkdown(page, 'Fallback', 'Hi');
    await page.route('**/standalone-template.html', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><title>Fallback</title></html>' }));
    let downloads = 0;
    page.on('download', () => { downloads++; });
    await documentAction(page, '#export-html');
    await expect(page.locator('#status-line')).toContainText('Could not export interactive HTML: the viewer could not be loaded.');
    await expect(page.locator('#status-line')).not.toContainText('2 MB');
    expect(downloads).toBe(0);
  });

  test('a document over 2 MB gets the size message', async ({ page }) => {
    await writeMarkdown(page, 'Huge', 'x'.repeat(2_100_000));
    let downloads = 0;
    page.on('download', () => { downloads++; });
    await documentAction(page, '#export-html');
    await expect(page.locator('#status-line')).toContainText('Could not export interactive HTML: the document is larger than 2 MB.');
    expect(downloads).toBe(0);
  });

  test('an older cached viewer never drops chosen values silently', async ({ page }, testInfo) => {
    await writeMarkdown(page, 'Older viewer', source);
    await preview(page);
    await page.getByRole('slider', { name: 'Amount' }).fill('7');
    await expect(page.locator('#rendered-document output[data-active-value="y"]')).toHaveText('21');
    const older = '<html>' + DATA_SLOT + '</html>';
    let requests = 0, body = [older, older];
    // The second request carries a query, so an installed service worker cannot answer it from its cache.
    await page.route('**/standalone-template.html*', route => route.fulfill({ status: 200, contentType: 'text/html', body: body[Math.min(requests++, body.length - 1)] }));
    let downloads = 0;
    page.on('download', () => { downloads++; });
    const exportCurrent = async () => {
      await documentAction(page, '#export-html');
      await exportDialog(page).getByLabel('Current values').check();
    };
    await exportCurrent();
    await exportDialog(page).getByRole('button', { name: 'Export', exact: true }).click();
    await expect(page.locator('#status-line')).toContainText('Could not export current values: the viewer is out of date.');
    expect(requests).toBe(2);
    expect(downloads).toBe(0);

    // The author's values need no newer viewer.
    await documentAction(page, '#export-html');
    expect(payload(await confirmExport(page, testInfo.outputPath('older.html')))).toEqual({ title: 'Older viewer', text: source, format: 'markdown' });

    // A current viewer fetched in place of the old one takes them.
    requests = 0; body = [older, INPUTS_MARKER + older];
    await exportCurrent();
    expect(payload(await confirmExport(page, testInfo.outputPath('newer.html')))).toMatchObject({ inputs: { values: [['x', 7]] } });
    expect(requests).toBe(2);
  });
});
