import { polishedMarkdown, assertPolishedMarkdown } from './markdown-polish-helpers';
import { expect, test, type Page } from '@playwright/test';
import { currentDocumentId, openFind, pickDocumentRow, setAutosave } from './settings-helpers';
import { readStoredDocs } from './storage-helpers';

const source = `# Active document

:::note
A useful note.
:::

| Name | Value |
| --- | --- |
| A | B |

Inline $x={{y}}$.

$$
y={{y}}
$$

\`\`\`calc
input x = 2
y = x * 3
\`\`\`

:input[x] :value[y]
`;
async function markdown(page: Page, text = source): Promise<void> {
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeEnabled();
  await page.locator('#editor').fill(text);
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('markdown');
  await page.locator('#doc-menu-open').click();
  await expect(page.locator('#doc-menu')).toBeHidden();
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
}
async function rendered(page: Page): Promise<void> {
  await page.locator('#document-view-preview').click();
  await expect(page.locator('#rendered-document .active-doc')).toBeVisible();
}

test('Markdown format persists; rendered calc inputs persist separately from source', async ({ page }) => {
  await markdown(page);
  await rendered(page);
  const root = page.locator('#rendered-document');
  await expect(root.locator('.callout-note')).toContainText('A useful note');
  await expect(root.locator('table')).toContainText('Value');
  await expect(root.locator('math')).toHaveCount(2);
  const input = root.locator('input[data-active-input="x"]');
  await input.fill('4');
  await input.dispatchEvent('input');
  await expect(root.locator('output')).toHaveText('12');
  await expect(root.locator('math').first()).toContainText('12');
  await expect(page.locator('#editable-input-status')).toHaveText('Inputs saved on this device.');
  const rows = await readStoredDocs(page, true);
  expect(rows[0]).toMatchObject({ text: source, format: 'markdown' });
  await page.reload();
  await expect(page.locator('#rendered-document .active-doc')).toBeVisible();
  await expect(page.locator('#rendered-document input')).toHaveValue('4');
  expect(await readStoredDocs(page, true)).toEqual(rows);
  await page.locator('#doc-menu-open').click();
  await expect(page.locator('#document-format')).toHaveValue('markdown');
});

test('rendered window follows another editor and problems navigate to source', async ({ page, context }) => {
  await markdown(page);
  const other = await context.newPage();
  await other.goto('/editor.html');
  await expect(other.locator('#editor')).toHaveValue(source);
  await rendered(other);
  await page.locator('#editor').fill(source.replace('A useful note.', 'Changed note.'));
  await expect(other.locator('.callout-note')).toContainText('Changed note.');
  await page.locator('#editor').fill('Title\n\n```calc\ny = unknown\n```');
  await expect(other.locator('#render-problems')).toBeVisible();
  await other.locator('#render-problems summary').click();
  await other.locator('#render-problem-list button').first().click();
  await expect(other.locator('#editor')).toBeVisible();
  const position = await other.locator('#editor').evaluate((el: HTMLTextAreaElement) => el.selectionStart);
  expect(position).toBeGreaterThanOrEqual('Title\n\n```calc\n'.length);
});

test('private format changes remain only in memory', async ({ page }) => {
  await page.goto('/editor.html');
  await page.locator('#editor').fill('Saved as plain');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await setAutosave(page, false);
  const before = await readStoredDocs(page, true);
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('markdown');
  await page.locator('#doc-menu-open').click();
  await expect(page.locator('#doc-menu')).toBeHidden();
  await rendered(page);
  expect(await readStoredDocs(page, true)).toEqual(before);
  expect(before.every(row => row.format !== 'markdown')).toBe(true);
});

test('Markdown reading area fits 320px with formulas scrolling locally', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await markdown(page, source + '\n$' + 'x+'.repeat(200) + 'x$');
  await rendered(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test.describe('with the offline service worker', () => {
  // The suite blocks service workers by default (#683); this case needs the real one.
  test.use({ serviceWorkers: 'allow' });
  test('plain documents never request active-md chunks, including offline installation', async ({ page, context }) => {
    const active: string[] = [];
    context.on('request', request => { if (/\/assets\/(active-renderer|katex|edit-diagnostics-worker|render-worker)-/.test(request.url()) || request.resourceType() === 'font') active.push(request.url()); });
    await page.goto('/editor.html');
    await expect(page.locator('#editor')).toBeEnabled();
    await page.locator('#editor').fill('Plain text');
    await expect(page.locator('#save-indicator')).toHaveText('Saved');
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await expect(page.locator('#document-view')).toBeHidden();
    expect(active).toEqual([]);
  });
});

test.describe('with the offline service worker', () => {
  // The suite blocks service workers by default (#683); this case needs the real one.
  test.use({ serviceWorkers: 'allow' });
  test('rendered Markdown and changing math work offline after first online use', async ({ page, context }) => {
    await page.goto('/editor.html');
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    // The next navigation is controlled; renderer-only assets are cached by actual use.
    await markdown(page);
    await rendered(page);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('#rendered-document input')).toHaveValue('2');
    await page.locator('#rendered-document input').fill('7');
    await expect(page.locator('#rendered-document output')).toHaveText('21');
    await expect(page.locator('#rendered-document math').first()).toContainText('21');
  });
});

test('format changes follow the document across windows', async ({ page, context }) => {
  await page.goto('/editor.html');
  await page.locator('#editor').fill('# Shared format');
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  const other = await context.newPage(); await other.goto('/editor.html');
  await expect(other.locator('#editor')).toHaveValue('# Shared format');
  await expect(other.locator('#document-view')).toBeHidden();
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('markdown');
  await expect(other.locator('#document-view')).toBeVisible();
  await rendered(other);
  await expect(other.locator('#rendered-document h1')).toHaveText('Shared format');
  await page.locator('#document-format').selectOption('plain');
  await expect(other.locator('#document-view')).toBeHidden();
  await expect(other.locator('#editor')).toHaveValue('# Shared format');
});

test('switching to Rendered waits for composition to finish', async ({ page }) => {
  await markdown(page);
  await page.locator('#editor').dispatchEvent('compositionstart');
  await page.locator('#document-view-preview').click();
  await expect(page.locator('#document-view-edit')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#editor')).toBeVisible();
  await page.locator('#editor').dispatchEvent('compositionend', { data: '' });
  await rendered(page);
});

test('Format cannot edit a provisional document while storage is still opening', async ({ page }) => {
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args: Parameters<IDBFactory['open']>) {
      IDBFactory.prototype.open = open;
      const request = open.apply(this, args);
      let handler: ((event: Event) => void) | undefined;
      Object.defineProperty(request, 'onsuccess', { configurable: true, set(value: typeof handler) { handler = value; } });
      request.addEventListener('success', event => {
        (window as unknown as { releaseMarkdownBoot: () => void }).releaseMarkdownBoot = () => handler?.call(request, event);
      });
      return request;
    };
  });
  await page.goto('/editor.html');
  await expect(page.locator('#editor')).toBeDisabled();
  await expect(page.locator('#document-format')).toBeDisabled();
  await expect.poll(() => page.evaluate(() => typeof (window as unknown as { releaseMarkdownBoot?: unknown }).releaseMarkdownBoot)).toBe('function');
  await page.evaluate(() => (window as unknown as { releaseMarkdownBoot: () => void }).releaseMarkdownBoot());
  await expect(page.locator('#editor')).toBeEnabled();
  await expect(page.locator('#document-format')).toBeEnabled();
});

test('entering Rendered preserves pending Find and Replace edits', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await markdown(page);
  await openFind(page);
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await page.locator('#find-text').fill('pending find');
  await page.locator('#replace-text').fill('pending replacement');
  await page.locator('#document-view-preview').click();
  await page.clock.runFor(400);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  const fields = await page.evaluate(() => new Promise<{ find: string; replace: string }>((resolve, reject) => {
    const open = indexedDB.open('typebridge');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const get = db.transaction('documents').objectStore('documents').getAll();
      get.onsuccess = () => { db.close(); resolve(get.result[0]); };
      get.onerror = () => reject(get.error);
    };
  }));
  expect(fields).toMatchObject({ find: 'pending find', replace: 'pending replacement' });
  await page.clock.resume();
  await page.reload();
  await page.locator('#document-view-edit').click();
  await openFind(page);
  await expect(page.locator('#find-text')).toHaveValue('pending find');
  await expect(page.locator('#replace-text')).toHaveValue('pending replacement');
});

test('published renderer keeps compact controls on one line and formatted math live', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await markdown(page, polishedMarkdown);
  await rendered(page);
  await assertPolishedMarkdown(page.locator('#rendered-document'));
});

for (const width of [320, 390, 1280]) {
  test(`Edit/Preview is one click on the title row at ${width}px, including Focus`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await markdown(page, '# Preview switch\n\nSame source.');
    const group = page.getByRole('group', { name: 'View', exact: true });
    const edit = group.getByRole('button', { name: 'Edit', exact: true });
    const preview = group.getByRole('button', { name: 'Preview', exact: true });
    await expect(edit).toHaveAttribute('aria-pressed', 'true');
    await expect(preview).toHaveAttribute('aria-pressed', 'false');
    const geometry = [];
    for (const focus of [false, true]) {
      if (focus) await page.locator('#focus-mode').click();
      await expect(group).toBeVisible();
      const boxes = await Promise.all(['#doc-menu-open', '#autosave', '#document-view', '#save-indicator'].map(id => page.locator(id).boundingBox()));
      const centres = boxes.map(box => box!.y + box!.height / 2);
      expect(Math.max(...centres) - Math.min(...centres)).toBeLessThanOrEqual(4);
      // Autosave and its status stay adjacent; the view control follows both (#316).
      const autosave = (await page.locator('.autosave-doc-toggle').boundingBox())!;
      const saved = (await page.locator('#save-indicator').boundingBox())!;
      const view = (await group.boundingBox())!;
      expect(saved.x).toBeGreaterThanOrEqual(autosave.x + autosave.width);
      expect(saved.x - (autosave.x + autosave.width)).toBeLessThanOrEqual(8);
      expect(view.x).toBeGreaterThanOrEqual(saved.x + saved.width);
      const editTop = (await page.locator('#editor').boundingBox())!.y;
      await preview.click();
      await expect(preview).toHaveAttribute('aria-pressed', 'true');
      await expect(edit).toHaveAttribute('aria-pressed', 'false');
      await expect(page.locator('#editor')).toBeHidden();
      await expect(page.locator('#rendered-document h1')).toHaveText('Preview switch');
      const previewTop = (await page.locator('#rendered-document').boundingBox())!.y;
      expect(previewTop).toBeLessThanOrEqual(editTop);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width <= 640) for (const button of [edit, preview]) {
        // Firefox's protocol quad subtraction can turn an exact 44px border box
        // into 43.9999847 at fractional positions. Read the DOMRect size directly.
        const box = await button.evaluate(element => {
          const rect = element.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        });
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
      await page.screenshot({ path: testInfo.outputPath(`preview-${width}-${focus ? 'focus' : 'normal'}.png`) });
      // Native keyboard button behavior remains available with the icon-only UI.
      await edit.focus(); await edit.press('Enter');
      await expect(edit).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('#editor')).toHaveValue('# Preview switch\n\nSame source.');
      geometry.push({ width, focus, editTop, previewTop });
    }
    await testInfo.attach('view-switch-geometry.json', { body: JSON.stringify(geometry), contentType: 'application/json' });
  });
}

test('phone view targets retain exact DOM sizes at fractional positions (#168)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await markdown(page, '# Fractional targets');
  const sizes = await page.locator('#document-view').evaluate(group => {
    const buttons = Array.from(group.querySelectorAll('button'));
    const measure = () => buttons.map(button => {
      const rect = button.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    });
    // Exercise the fractional coordinates that expose Firefox protocol rounding.
    const positions = [0, 0.01, 0.02, 0.03, 0.04, 0.05].map(offset => {
      group.style.marginLeft = `${offset}px`;
      return measure();
    });
    // Negative control: this measurement must still report a genuinely undersized target.
    buttons[0].style.minWidth = '43px';
    buttons[0].style.width = '43px';
    const undersized = measure()[0].width;
    buttons[0].style.removeProperty('min-width');
    buttons[0].style.removeProperty('width');
    group.style.removeProperty('margin-left');
    return { positions, undersized };
  });
  for (const position of sizes.positions) for (const box of position) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(sizes.undersized).toBe(43);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('Edit shows live compact Problems, focuses exact source without opening Preview, and preserves collapse', async ({ page, context }) => {
  const text = '# &copy; 😀\n\n' + 'A wrapped line of prose. '.repeat(35) + '\n\n' + 'Line\n'.repeat(35) +
    '\n```calc\ny = unknown\nss = ss\n```';
  await page.setViewportSize({ width: 390, height: 730 });
  await markdown(page, text);
  const panel = page.locator('#edit-problems');
  const problems = panel.locator('button');
  const summary = panel.locator('summary');
  await expect(panel).toBeVisible({ timeout: 15_000 });
  await expect(summary).toHaveText('Problems: 2 errors, 0 warnings');
  await expect(problems).toHaveCount(2);
  await expect(panel.locator('li')).toHaveCount(0);
  await expect(problems.first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.locator('#rendered-document')).toBeHidden();
  await expect(page.locator('#rendered-document .active-doc')).toHaveCount(0);
  const other = await context.newPage();
  await other.goto('/editor.html');
  await expect(other.locator('#editor')).toHaveValue(text);
  await rendered(other);
  // Return to this editor, leaving the other window in Preview.
  const unknown = problems.filter({ hasText: 'unknown name "unknown"' });
  await unknown.focus();
  await unknown.press('Enter');
  await expect(page.locator('#editor')).toBeFocused();
  expect(await page.locator('#editor').evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(text.indexOf('unknown'));
  expect(await page.locator('#editor').evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(page.locator('#document-view-edit')).toHaveAttribute('aria-pressed', 'true');
  await expect(other.locator('#document-view-preview')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#editor')).toHaveValue(text);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await summary.click();
  await expect(problems.first()).toBeHidden();
  // Rapid changes clear old errors immediately, and only the final revision is presented.
  await page.locator('#editor').fill('```calc\na = retired\n```');
  await page.locator('#editor').fill('```calc\nx = current\n```');
  await expect(summary).toHaveText('Problems: 1 error, 0 warnings', { timeout: 15_000 });
  await expect(problems.first()).toBeHidden();
  await summary.click();
  await expect(problems.first()).toContainText('unknown name "current"');
  await page.locator('#editor').fill('```calc\nx = 2\n```');
  await expect(panel).toBeHidden();
  await expect(problems).toHaveCount(0);
  await expect(page.locator('#editor')).toHaveValue('```calc\nx = 2\n```');
  await expect(other.locator('#document-view-preview')).toHaveAttribute('aria-pressed', 'true');
});

test.describe('with the offline service worker', () => {
  // The suite blocks service workers by default (#683); this case needs the real one.
  test.use({ serviceWorkers: 'allow' });
  test('Edit check runs offline after initial use, never loads images or mounts controls', async ({ page, context }) => {
    const requests: string[] = [];
    context.on('request', request => { if (new URL(request.url()).hostname === 'example.test') requests.push(request.url()); });
    await page.goto('/editor.html');
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await markdown(page, '![](https://example.test/photo.png)\n\n```calc\ninput x = 2\ny = missing\n```\n:input[x]');
    await expect(page.locator('#edit-problem-list')).toContainText('missing', { timeout: 15_000 });
    await expect(page.locator('#rendered-document').locator('input, img')).toHaveCount(0);
    expect(requests).toEqual([]);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('#edit-problem-list')).toContainText('missing', { timeout: 15_000 });
    await page.locator('#editor').fill('```calc\ny = stillMissing\n```');
    await expect(page.locator('#edit-problem-list')).toContainText('stillMissing', { timeout: 15_000 });
    expect(requests).toEqual([]);
  });
});

test('IME and plain format retire live Edit diagnostics', async ({ page }) => {
  const field = page.locator('#editor');
  await markdown(page, '```calc\nx = nope\n```');
  await expect(page.locator('#edit-problems')).toBeVisible({ timeout: 15_000 });
  await field.dispatchEvent('compositionstart');
  await expect(page.locator('#edit-problems')).toBeHidden();
  await expect(page.locator('#edit-problem-list button')).toHaveCount(0);
  await field.dispatchEvent('compositionend', { data: '' });
  await expect(page.locator('#edit-problems')).toBeVisible({ timeout: 15_000 });
  await page.locator('#doc-menu-open').click();
  await page.locator('#document-format').selectOption('plain');
  await expect(page.locator('#edit-problems')).toBeHidden();
  await expect(page.locator('#edit-problem-list button')).toHaveCount(0);
  await expect(page.locator('#document-view')).toBeHidden();
});

test('Edit warning positions use original Unicode coordinates; retired links cannot be activated', async ({ page }) => {
  const source = '😀 &copy; :checkbox[foo]{input=pr}\n\n```calc\ny = unknown\n```';
  await markdown(page, source);
  await expect(page.locator('#edit-problems-summary')).toHaveText('Problems: 1 error, 1 warning', { timeout: 15_000 });
  const warning = page.locator('#edit-problem-list button[data-severity="warning"]');
  await expect(warning).toContainText('1:11');
  await warning.click();
  expect(await page.locator('#editor').evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(source.indexOf(':checkbox'));
  await page.evaluate(() => {
    const link = document.querySelector<HTMLButtonElement>('#edit-problem-list button')!;
    document.body.addEventListener('click-retired-diagnostic', () => link.click(), { once: true });
  });
  await page.locator('#editor').fill('```calc\ny = newName\n```');
  await expect(page.locator('#edit-problem-list button')).toHaveCount(0);
  await page.evaluate(() => {
    const field = document.querySelector<HTMLTextAreaElement>('#editor')!;
    field.setSelectionRange(2, 2);
    document.body.dispatchEvent(new Event('click-retired-diagnostic'));
  });
  expect(await page.locator('#editor').evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(2);
  await expect(page.locator('#edit-problem-list')).toContainText('newName', { timeout: 15_000 });
});

test('Edit remains responsive when Markdown validation hits its work deadline, then recovers', async ({ page }) => {
  // Synthetic bounded parser regression from ActiveMD #702, never sent outside the browser.
  const pathological = '!['.repeat(5461) + 'x' + '](b)'.repeat(5461);
  await markdown(page, '```calc\nx = badName\n```');
  await expect(page.locator('#edit-problems')).toBeVisible({ timeout: 15_000 });
  const started = page.waitForEvent('worker');
  await page.locator('#editor').fill(pathological);
  await started;
  // This timer is on the editor's main thread and spans the worker startup/parse.
  const elapsed = await page.evaluate(() => new Promise<number>(resolve => {
    const start = performance.now();
    setTimeout(() => resolve(performance.now() - start), 1000);
  }));
  expect(elapsed).toBeLessThan(2500);
  await expect(page.locator('#edit-problems-status')).toContainText('unavailable', { timeout: 15_000 });
  await expect(page.locator('#edit-problems')).toBeHidden();
  await expect(page.locator('#editor')).toHaveValue(pathological);
  await page.locator('#editor').fill('```calc\nx = recoveredName\n```');
  await expect(page.locator('#edit-problem-list')).toContainText('recoveredName', { timeout: 15_000 });
  await expect(page.locator('#edit-problems-status')).toBeHidden();
  await expect(page.locator('#document-view-edit')).toHaveAttribute('aria-pressed', 'true');
});

test('host editor window Problems link stays in Edit while the other window stays in Preview', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => localStorage.setItem('typebridge.host.layoutMode.v1', 'free'));
  await page.goto('/');
  const main = page.frameLocator('.host-window[data-window-id="main"] iframe');
  const source = '# Host document\n\n```calc\nx = unknownName\n```\n\n:input[x]';
  await expect(main.locator('#editor')).toBeEnabled({ timeout: 15_000 });
  await main.locator('#editor').fill(source);
  await main.locator('#doc-menu-open').click();
  await main.locator('#document-format').selectOption('markdown');
  await main.locator('#doc-menu-open').click();
  await expect(main.locator('#save-indicator')).toHaveText('Saved');
  await expect(main.locator('#edit-problem-list')).toContainText('unknownName', { timeout: 15_000 });
  await main.locator('#line-numbers').check();
  await expect(main.locator('#source-decoration .source-line-number').first()).toBeVisible();
  const docId = await currentDocumentId(main);
  await page.getByRole('button', { name: 'New window' }).click();
  const second = page.frameLocator('.host-window[data-window-id="w2"] iframe');
  await expect(second.locator('#editor')).toBeEnabled({ timeout: 15_000 });
  await expect(second.locator('#line-numbers')).not.toBeChecked();
  await page.getByRole('button', { name: 'Tile side by side' }).click();
  await second.locator('#doc-menu-open').click();
  await pickDocumentRow(second, docId);
  await expect(second.locator('#editor')).toHaveValue(source);
  await second.locator('#document-view-preview').click();
  await expect(second.locator('#source-decoration')).toBeHidden();
  await expect(main.locator('#line-numbers')).toBeChecked();
  await expect(second.locator('#render-problems')).toBeVisible();
  await expect(second.locator('#edit-problems')).toBeHidden();
  await main.locator('#edit-problem-list button').filter({ hasText: 'unknown name "unknownName"' }).click();
  await expect(main.locator('#editor')).toBeFocused();
  expect(await main.locator('#editor').evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(source.indexOf('unknownName'));
  await expect(main.locator('#document-view-edit')).toHaveAttribute('aria-pressed', 'true');
  await expect(second.locator('#document-view-preview')).toHaveAttribute('aria-pressed', 'true');
  await expect(second.locator('#rendered-document')).toBeVisible();
  await main.locator('#editor').fill('# Host document\n\n```calc\nx = 2\n```\n\n:value[x]');
  await expect(main.locator('#edit-problems')).toBeHidden();
  await expect(second.locator('#rendered-document output')).toHaveText('2');
});
