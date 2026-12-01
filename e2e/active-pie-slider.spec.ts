import { expect, test } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';

// ActiveMD 0.14.0 (#412): pie charts normalize their values; a slider can hide its own number.
// ActiveMD 0.15.0: a slice can keep its own color (color=).
// ActiveMD 0.16.0: pct formats a number already in percent; share= formats the pie's percentages.
const source = [
  // Weights 60/30/30 sum to 120, so raw values shown as percentages would fail the share checks.
  '```calc', 'input us = 60 in 0..100', 'input bonds = 30 in 0..100', 'cash = 30', '```', '',
  'US :slider[US stocks]{input=us step=10 output=none} :value[us]{format=pct}, bonds :edit[Bonds]{input=bonds}', '',
  ':::pie[Portfolio]{share=percent:1}', '::slice[US stocks]{value=us}', '::slice[Bonds]{value=bonds color=3}', '::slice[Cash]{value=cash color=4}', ':::',
].join('\n');

test('a pie chart draws and follows its inputs; output=none leaves only the author\'s number', async ({ page }) => {
  const encoded = await encodeSharePayload({ title: 'Pie', text: source, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + encoded.payload);
  const doc = page.locator('#read-text');
  const pie = doc.locator('figure.active-pie');
  await expect(pie.getByRole('img', { name: 'Pie chart: Portfolio' })).toBeVisible();
  await expect(pie.locator('.active-chart-share')).toHaveText(['50.0%', '25.0%', '25.0%']);
  await expect(pie.locator('svg path')).toHaveCount(3);
  await expect(pie.locator('.active-chart-swatch')).toHaveClass([/active-chart-c1/, /active-chart-c3/, /active-chart-c4/]);
  const size = await pie.locator('svg').boundingBox();
  expect(size!.width).toBeGreaterThan(80);
  // The slider has no <output> of its own: the only one is :value[us].
  await expect(doc.locator('output')).toHaveCount(1);
  await expect(doc.locator('output')).toHaveText('60%');
  const bonds = doc.getByRole('spinbutton', { name: 'Bonds' });
  await bonds.fill('0');
  await expect(pie.locator('.active-chart-share')).toHaveText(['66.7%', '0.0%', '33.3%']);
  await expect(pie.locator('svg path')).toHaveCount(2);
  // Bonds (0) is not drawn; US and Cash keep their colors after the redraw.
  await expect(pie.locator('svg path')).toHaveClass([/active-chart-c1/, /active-chart-c4/]);
});
