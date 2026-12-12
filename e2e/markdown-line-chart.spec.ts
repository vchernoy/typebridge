import { test, expect } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';

// ActiveMD 0.24.0: a line chart over generated rows, a live value in a chart title, and the plain and compact formats.
const source = [
  '```calc',
  'input years = 3 in 1..10',
  'input start = 1200000 in 0..5000000',
  'fn year(prev) prev with { year: prev.year + 1, balance: prev.balance * 1.05 }',
  'y0 = { year: 0, balance: start }',
  '```',
  '',
  ':slider[Years]{input=years step=1}',
  '',
  'Until :value[2026 + years]{format=plain}, starting from :value[start]{format=compact}.',
  '',
  ':::pie[Split after :value[years]{format=int} years]',
  '::slice[Start]{value=start}',
  '::slice[Growth]{value="start * 0.05 * years"}',
  ':::',
  '',
  ':::line[Balance by year]{from=y0 next="year(row)" until="row.year >= years" limit=11 x="2026 + row.year" xformat=plain format=compact}',
  '::series[Balance]{value=row.balance}',
  ':::',
  '',
].join('\n');

test('a shared document with a line chart, a live chart title and plain and compact numbers renders and updates', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  const encoded = await encodeSharePayload({ title: 'Line chart', text: source, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + encoded.payload);
  const root = page.locator('#read-text');
  await expect(root.locator('output[data-active-value="2026 + years"]')).toHaveText('2029');
  await expect(root.locator('output[data-active-value="start"]')).toHaveText('1.2M');

  const pie = root.locator('figure.active-pie');
  await expect(pie.locator('figcaption')).toHaveText('Split after 3 years');
  const line = root.locator('figure.active-line');
  await expect(line.locator('figcaption')).toHaveText('Balance by year');
  await expect(line.locator('svg path.active-line-path')).toHaveCount(1);
  const years = line.locator('.active-line-data tbody th');
  await expect(years).toHaveText(['2026', '2027', '2028', '2029']);

  // Moving the slider updates the plain year, the live pie title and the line chart's rows.
  await root.getByRole('slider', { name: 'Years' }).fill('6');
  await expect(root.locator('output[data-active-value="2026 + years"]')).toHaveText('2032');
  await expect(pie.locator('figcaption')).toHaveText('Split after 6 years');
  await expect(years).toHaveCount(7);
  await expect(years.last()).toHaveText('2032');

  await expect(root.locator('.active-error')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
