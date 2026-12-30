import { test, expect, type Frame, type Page } from '@playwright/test';

const source = '# Laptop calculator\n\n```calc\ninput x = 2 in 0..10\ny = x * 3\n```\n\n:slider[X]{input=x} :value[y]\n\n' + 'A line of preview content.\n\n'.repeat(45);

async function openMarkdown(page: Page, host: boolean): Promise<Page | Frame> {
  await page.goto(host ? '/' : '/editor.html');
  let view: Page | Frame = page;
  if (host) {
    const iframe = page.locator('.host-window[data-window-id="main"] iframe');
    await expect(page.frameLocator('.host-window[data-window-id="main"] iframe').locator('#editor')).toBeEnabled();
    await page.getByRole('button', { name: 'Tile stacked', exact: true }).click();
    view = (await (await iframe.elementHandle())!.contentFrame())!;
  }
  await expect(view.locator('#editor')).toBeEnabled();
  await view.locator('#editor').fill(source);
  await view.locator('#doc-menu-open').click();
  await view.locator('#document-format').selectOption('markdown');
  await view.locator('#doc-menu-open').click();
  await expect(view.locator('#save-indicator')).toHaveText('Saved');
  return view;
}

async function preview(view: Page | Frame): Promise<void> {
  await view.locator('#document-view-preview').click();
  await expect(view.locator('#rendered-document .active-doc')).toBeVisible();
  await expect(view.locator('#editable-input-state')).toBeVisible();
}

test('laptop host gives content room while retaining 44px controls and keyboard reset', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 750 });
  const view = await openMarkdown(page, true);
  const height = () => view.evaluate(() => innerHeight);
  // The unchanged baseline spent 129px of the iframe outside the editor and 212px outside Preview.
  expect((await view.locator('#editor').boundingBox())!.height).toBeGreaterThanOrEqual(await height() - 120);
  const hostTargets = await page.locator('#host-toolbar button, .host-window-close').evaluateAll(els => els.map(el => el.getBoundingClientRect().height));
  expect(hostTargets.length).toBeGreaterThan(3);
  expect(hostTargets.every(h => h >= 44)).toBe(true);
  await preview(view);
  expect((await view.locator('#rendered-document').boundingBox())!.height).toBeGreaterThanOrEqual(await height() - 145);
  const status = await view.locator('#editable-input-status').boundingBox();
  const reset = view.locator('#editable-input-reset');
  const button = (await reset.boundingBox())!;
  expect(button.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(status!.y + status!.height / 2 - button.y - button.height / 2)).toBeLessThan(2);
  expect((await view.locator('#editable-input-state').boundingBox())!.height).toBeLessThanOrEqual(46);
  const input = view.locator('#rendered-document input[data-active-input="x"]');
  await input.fill('5');
  await expect(view.locator('#rendered-document output[data-active-value="y"]')).toHaveText('15');
  await reset.focus(); await expect(reset).toBeFocused(); await page.keyboard.press('Enter');
  await expect(input).toHaveValue('2');
  await expect(view.locator('#rendered-document output[data-active-value="y"]')).toHaveText('6');
});

test('long preview conflict messages and both actions wrap at enlarged text without clipping focus', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 750 });
  const view = await openMarkdown(page, true); await preview(view);
  // Exercise layout with an existing conflict action, not storage-conflict business logic.
  await view.evaluate(() => {
    document.querySelector('#editable-input-status')!.textContent = 'Saved inputs changed. Load saved inputs to continue saving. Your current values remain here until you choose what to do. ' + 'LongDocumentIdentifier'.repeat(4);
    (document.querySelector('#editable-input-load') as HTMLButtonElement).hidden = false;
    document.documentElement.style.fontSize = '200%';
  });
  const panel = view.locator('#editable-input-state');
  const reset = view.locator('#editable-input-reset');
  const load = view.locator('#editable-input-load');
  await expect(reset).toBeVisible(); await expect(load).toBeVisible();
  const layout = await panel.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { width: el.clientWidth, scrollWidth: el.scrollWidth, height: el.clientHeight, scrollHeight: el.scrollHeight, bottom: r.bottom, viewport: innerHeight, overflow: document.documentElement.scrollWidth > innerWidth };
  });
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width + 1);
  expect(layout.scrollHeight).toBeLessThanOrEqual(layout.height + 1);
  expect(layout.bottom).toBeLessThanOrEqual(layout.viewport);
  expect(layout.overflow).toBe(false);
  await reset.focus(); await expect(reset).toBeFocused(); await expect(reset).toBeInViewport();
  await page.keyboard.press('Tab'); await expect(load).toBeFocused(); await expect(load).toBeInViewport();
});

for (const width of [1180, 390]) {
  test(`standalone editor preserves actions and fitting preview status at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 750 });
    const view = await openMarkdown(page, false);
    if (width === 1180) expect((await view.locator('#editor').boundingBox())!.y).toBeLessThan(250);
    await preview(view);
    const status = (await view.locator('#editable-input-status').boundingBox())!;
    const reset = (await view.locator('#editable-input-reset').boundingBox())!;
    expect(reset.height).toBeGreaterThanOrEqual(44);
    if (width === 390) {
      expect(reset.y).toBeGreaterThanOrEqual(status.y + status.height);
      expect(await view.locator('.workspace').evaluate(el => getComputedStyle(el).paddingTop)).toBe('12px');
    } else {
      expect((await view.locator('#rendered-document').boundingBox())!.y).toBeLessThan(225);
      expect(Math.abs(status.y + status.height / 2 - reset.y - reset.height / 2)).toBeLessThan(2);
    }
    expect(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
