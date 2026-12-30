import { expect, test } from '@playwright/test';

test('laptop editor keeps the input status and reset action in one row', async ({ page }, info) => {
  await page.setViewportSize({ width: 1180, height: 750 });
  await page.goto('/');
  const ui = page.frameLocator('.host-window[data-window-id="main"] iframe');
  const editor = ui.locator('#editor');
  await expect(editor).toBeEnabled();
  await editor.fill([
    '## Trip time comparison', '',
    '```calc', 'input a = 100 in 1..200', 'input b = 120 in 1..200', 'input show = 0',
    'first = 6000 / a', 'second = 6000 / b', '```', '',
    '::button[City 50 vs 60]{apply="{a: 50, b: 60}"}',
    '::button[Highway 100 vs 120]{apply="{a: 100, b: 120}"}',
    '::button[Swap cars]{apply="{a: b, b: a}"}', '',
    '| Car 1 | Car 2 |', '| --- | --- |',
    '| :edit{input=a} km/h | :edit{input=b} km/h |', '',
    ':::bars[Trip time in minutes]{format=fixed:1}', '::bar[Car 1]{value=first}',
    '::bar[Car 2]{value=second}', ':::', '',
    ':checkbox[Show detailed results]{input=show}', '',
    ':::details[Model assumptions]', 'Each car travels 100 km at constant speed.', ':::',
  ].join('\n'));
  await ui.locator('#doc-menu-open').click();
  await ui.locator('#document-format').selectOption('markdown');
  await ui.locator('#doc-menu-open').click();
  await expect(ui.locator('#save-indicator')).toHaveText('Saved');
  const editHeight = await editor.evaluate(el => el.clientHeight);
  await ui.locator('#document-view-preview').click();
  const reset = ui.locator('#editable-input-reset');
  await expect(reset).toBeVisible();
  await page.mouse.move(0, 0);
  const preview = await ui.locator('#rendered-document').evaluate(el => el.clientHeight);
  const status = await ui.locator('#editable-input-status').boundingBox();
  const button = await reset.boundingBox();
  console.log({ editHeight, preview, status, button });
  await info.attach('laptop-preview', { body: await page.screenshot(), contentType: 'image/png' });
  expect(button!.height).toBeGreaterThanOrEqual(44);
  expect(status!.y + status!.height).toBeGreaterThan(button!.y);
  expect(status!.y).toBeLessThan(button!.y + button!.height);
  expect(preview).toBeGreaterThanOrEqual(480);
});
