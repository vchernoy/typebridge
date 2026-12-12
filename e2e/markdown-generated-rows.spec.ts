import { test, expect } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';

// ActiveMD 0.23.0: arrays of numbers, and a table and stacked columns generated from a first row and a step.
const source = [
  '```calc',
  'input years = 3 in 1..10',
  'input rate = 5 in 0..20',
  'deposits = [1000, 1200, 800]',
  'fn step(r) r with { year: r.year + 1, paid: r.paid + 100, balance: r.balance * (1 + rate / 100) + 100 }',
  'y0 = { year: 0, paid: sum(deposits), balance: sum(deposits) }',
  '```',
  '',
  ':slider[Years]{input=years step=1} :slider[Growth]{input=rate step=1}',
  '',
  'Deposits: :value[sum(deposits)]{format=int} over :value[len(deposits)] payments, average :value[mean(deposits)]{format=int}.',
  '',
  ':::table[Year by year]{from=y0 next="step(row)" until="row.year >= years" limit=11 format=int}',
  '::col[Year]{value=row.year}',
  '::col[Paid]{value=row.paid}',
  '::col[Balance]{value=row.balance}',
  ':::',
  '',
  ':::bars[Paid and growth]{direction=up from=y0 next="step(row)" until="row.year >= years" limit=11 format=int}',
  '::bar[Year {{row.year}}]',
  '::segment[Paid]{value=row.paid color=1}',
  '::segment[Growth]{value="row.balance - row.paid" color=3}',
  ':::',
  '',
].join('\n');

test('a shared document with arrays and generated rows renders and updates', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  const encoded = await encodeSharePayload({ title: 'Generated rows', text: source, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + encoded.payload);
  const root = page.locator('#read-text');
  await expect(root.locator('output[data-active-value="sum(deposits)"]')).toHaveText('3,000');
  await expect(root.locator('output[data-active-value="len(deposits)"]')).toHaveText('3');
  await expect(root.locator('output[data-active-value="mean(deposits)"]')).toHaveText('1,000');

  const table = root.getByRole('table', { name: 'Year by year' });
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(4);
  await expect(rows.last()).toHaveText(/3\s*3,300\s*3,788/);
  const columns = root.locator('figure.active-bars-up .active-bars-list > li');
  await expect(columns).toHaveCount(4);
  await expect(columns.last()).toContainText('Year 3');

  // More years add rows and columns; no growth makes the balance what was paid.
  await root.getByRole('slider', { name: 'Years' }).fill('5');
  await expect(rows).toHaveCount(6);
  await expect(columns).toHaveCount(6);
  await root.getByRole('slider', { name: 'Growth' }).fill('0');
  await expect(rows.last()).toHaveText(/5\s*3,500\s*3,500/);

  await expect(root.locator('.active-error')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
