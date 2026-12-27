import { expect, test, type Page } from '@playwright/test';

const row = (page: Page, line: number) => page.locator('#source-decoration .source-line[data-line="' + line + '"]');
const marked = (page: Page) => page.locator('#source-decoration [data-severity]');

async function edit(page: Page, text: string, markdown = false): Promise<void> {
  await page.goto('/editor.html');
  const field = page.locator('#editor');
  await expect(field).toBeEnabled();
  await expect(field).toBeEditable();
  if (text.length > 10_000) await installLongSource(page, text);
  else await field.fill(text);
  if (markdown) {
    await page.locator('#doc-menu-open').click();
    await page.locator('#document-format').selectOption('markdown');
    await page.locator('#doc-menu-open').click();
  }
}

// A large deterministic draft is installed directly in the actual native field, as
// draft loading does. Dispatch normal input to exercise revision/history listeners;
// pointer location assertions below still use real native browser input.
async function installLongSource(page: Page, text: string): Promise<void> {
  await page.locator('#editor').evaluate((el: HTMLTextAreaElement, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, text);
}
// Assigning scrollTop changes the native hit target before the scroll event clears the old
// mirror rows. The app's earlier scroll listener schedules paint before this frame callback.
async function scrollNativeField(page: Page, top: number): Promise<void> {
  await page.locator('#editor').evaluate((field: HTMLTextAreaElement, top) => new Promise<void>(done => {
    const painted = (): void => { requestAnimationFrame(() => done()); };
    const before = field.scrollTop;
    field.addEventListener('scroll', painted, { once: true });
    field.scrollTop = top;
    // A clamped/no-op assignment emits no event.
    if (field.scrollTop === before) {
      field.removeEventListener('scroll', painted);
      done();
    }
  }), top);
}

async function clickNativeRow(page: Page, line: number): Promise<void> {
  const field = page.locator('#editor');
  // Check a real browser pointer against the native textarea, not just mirror math.
  const point = await field.evaluate((field: HTMLTextAreaElement, line) => {
    // Row nodes are replaced on every paint. Resolve and measure in the same browser task,
    // rather than holding a row handle across the protocol round trip.
    const el = document.querySelector<HTMLElement>('#source-decoration .source-line[data-line="' + line + '"]')!;
    const r = el.getBoundingClientRect();
    const b = field.getBoundingClientRect();
    const style = getComputedStyle(field);
    return { x: b.left + field.clientLeft + parseFloat(style.paddingLeft) + 3,
      y: r.top + parseFloat(style.lineHeight) / 2, top: b.top + field.clientTop, bottom: b.bottom - field.clientTop };
  }, line);
  expect(point.y).toBeGreaterThan(point.top);
  expect(point.y).toBeLessThan(point.bottom);
  await page.mouse.click(point.x, point.y);
  expect(await field.evaluate((el: HTMLTextAreaElement) => el.value.slice(0, el.selectionStart).split('\n').length)).toBe(line);
}

test('optional gutter preserves selection and follows native wrapping, scroll, resize and session reload', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const text = '😀 First\r\n' + 'Long wrapped words '.repeat(12) + '\r\n\r\n\tСyrillic and emoji 😃\r\n' + 'short line\n'.repeat(30);
  const normalized = text.replace(/\r\n/g, '\n');
  await edit(page, text);
  const field = page.locator('#editor');
  const option = page.locator('#line-numbers');
  // Native insertion can preserve CRLF (WebKit) or normalize it to LF. Verify
  // the accepted source, then require its exact bytes to survive decoration.
  const accepted = await field.inputValue();
  expect([text, normalized]).toContain(accepted);
  // Reload restores the saved source via the native textarea value setter,
  // which can normalize line endings differently from native insertion.
  const restored = await field.evaluate((_el, value) => {
    const probe = document.createElement('textarea');
    probe.value = value;
    return probe.value;
  }, accepted);
  expect([text, normalized]).toContain(restored);
  await expect(option).not.toBeChecked();
  await expect(page.locator('#source-decoration')).toBeHidden();
  await field.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 2));
  await option.check();
  await expect(field).toHaveValue(accepted);
  await field.scrollIntoViewIfNeeded();
  await scrollNativeField(page, 0);
  await expect(row(page, 1)).toBeVisible();
  await expect(row(page, 2).locator('.source-line-number')).toHaveText('2');
  expect(await field.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(2);
  const height = await row(page, 2).evaluate(el => el.getBoundingClientRect().height);
  expect(height).toBeGreaterThan(await field.evaluate(el => Number.parseFloat(getComputedStyle(el).lineHeight)));
  await clickNativeRow(page, 1);
  await expect(field).toHaveValue(accepted);
  // The fourth line may start below the visible area after the long wrap.
  await scrollNativeField(page, 230);
  await expect(row(page, 4)).toBeVisible();
  await clickNativeRow(page, 4);
  await expect(field).toHaveValue(accepted);
  await page.setViewportSize({ width: 800, height: 900 });
  await scrollNativeField(page, 0);
  await expect.poll(async () => { const h = (await row(page, 2).boundingBox())?.height ?? 0; return h > 0 && h < height; }).toBe(true);
  await clickNativeRow(page, 3);
  await expect(field).toHaveValue(accepted);
  await expect(page.locator('#caret-position')).toContainText('· ' + normalized.split('\n').length + ' lines');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800);
  await expect(page.locator('#save-indicator')).toHaveText('Saved');
  await page.reload();
  await expect(option).toBeChecked();
  await expect(field).toHaveValue(restored);
  await option.uncheck();
  await expect(field).toHaveValue(restored);
  await expect(page.locator('#source-decoration')).toBeHidden();
});

test('live error and warning rows are independent of numbers, current source, and Preview', async ({ page }) => {
  const text = '😀 &copy; :checkbox[foo]{input=pr}\n\n```calc\ny = unknown\nss = ss\n```';
  await edit(page, text, true);
  const field = page.locator('#editor');
  const gutter = page.locator('#source-decoration');
  await expect(page.locator('#edit-problems-summary')).toHaveText('Problems: 2 errors, 1 warning', { timeout: 15_000 });
  await expect(marked(page)).toHaveCount(3);
  await expect(row(page, 1)).toHaveAttribute('data-severity', 'warning');
  await expect(row(page, 4)).toHaveAttribute('data-severity', 'error');
  await expect(row(page, 5)).toHaveAttribute('data-severity', 'error');
  await expect(gutter.locator('.source-line-number')).toHaveCount(0);
  await expect(gutter).toHaveAttribute('aria-hidden', 'true');
  const target = await row(page, 4).evaluate(el => getComputedStyle(el).backgroundColor);
  expect(target).not.toBe('rgba(0, 0, 0, 0)');
  await page.locator('#line-numbers').check();
  await expect(row(page, 4).locator('.source-line-number')).toHaveText('4');
  await page.locator('#edit-problem-list button').filter({ hasText: 'unknown name "unknown"' }).click();
  expect(await field.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(text.indexOf('unknown'));
  await expect(page.locator('#document-view-edit')).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page, 4)).toHaveAttribute('data-severity', 'error');
  await field.dispatchEvent('compositionstart');
  await expect(marked(page)).toHaveCount(0);
  await field.dispatchEvent('compositionend', { data: '' });
  await expect(marked(page)).toHaveCount(3, { timeout: 15_000 });
  await field.fill('```calc\ny = 2\n```');
  await expect(marked(page)).toHaveCount(0);
  await expect(row(page, 2).locator('.source-line-number')).toHaveText('2');
  await page.locator('#document-view-preview').click();
  await expect(gutter).toBeHidden();
  await expect(page.locator('#line-numbers-label')).toBeHidden();
  await page.locator('#document-view-edit').click();
  await expect(page.locator('#line-numbers')).toBeChecked();
  await expect(row(page, 1)).toBeVisible();
  await expect(marked(page)).toHaveCount(0);
});

for (const count of [3001, 20000]) test('native line geometry remains aligned through ' + count + ' logical lines', async ({ page }) => {
  const text = Array.from({ length: count }, (_, i) => i % 97 === 0 ? '😀\t' + 'word '.repeat(30) : i % 7 === 0 ? '' : 'L' + i).join('\n');
  await edit(page, text);
  const field = page.locator('#editor');
  await page.locator('#line-numbers').check();
  await field.scrollIntoViewIfNeeded();
  for (const fraction of [0.51, 1]) {
    await field.evaluate((el: HTMLTextAreaElement, fraction) => { el.scrollTop = (el.scrollHeight - el.clientHeight) * fraction; }, fraction);
    // Scrolling updates the native field before its scroll event and the next
    // decoration frame. Old visible rows (e.g. line 8 at the top) are not
    // evidence that the deep scroll was painted. This regular deterministic
    // fixture must show middle or final logical lines, respectively.
    const min = fraction === 1 ? count - 100 : Math.floor(count * 0.4);
    const max = fraction === 1 ? count : Math.ceil(count * 0.65);
    let target = 0;
    await expect.poll(async () => {
      target = await page.locator('#source-decoration .source-line').evaluateAll((rows, range) => {
        const field = document.querySelector<HTMLTextAreaElement>('#editor')!;
        const box = field.getBoundingClientRect();
        const candidates = rows.filter(row => {
          const line = Number((row as HTMLElement).dataset.line);
          const r = row.getBoundingClientRect();
          return line >= range.min && line <= range.max && r.top > box.top + 20 && r.top < box.bottom - 50;
        });
        return Number((candidates.at(-1) as HTMLElement | undefined)?.dataset.line ?? 0);
      }, { min, max });
      return target;
    }).toBeGreaterThanOrEqual(min);
    await clickNativeRow(page, target);
    expect(await page.locator('#source-decoration .source-line').count()).toBeLessThan(500);
  }
  await expect(field).toHaveValue(text);
  await installLongSource(page, 'x\n'.repeat(20000));
  await expect(page.locator('#source-gutter-note')).toBeVisible();
  await expect(page.locator('#source-decoration')).toBeHidden();
  await expect(field).toBeEditable();
  await field.fill('short\n');
  await expect(page.locator('#source-gutter-note')).toBeHidden();
  await expect(row(page, 2)).toBeVisible();
});
