import { test, expect } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';

// ActiveMD 0.23.0: arrays of numbers, `if … then … else`, destructuring and expression function bodies.
const source = [
  '```calc',
  'input n = 4 in 1..12',
  'input rate = 5 in 0..20',
  'fn grow(x) x * (1 + rate / 100)',
  'prices = [12, 30, 7.5]',
  'months = range(1, n)',
  'paid = sum(for m in months do 100)',
  'big = len(for p in prices if p > 10 do p)',
  '{ balance, start } = { balance: grow(1000), start: 1000 }',
  'over = if sum(prices) > 40',
  '  then 1',
  '  else 0',
  '```',
  '',
  ':slider[Months]{input=n step=1} :slider[Growth]{input=rate step=1}',
  '',
  'Total :value[sum(prices)], :value[big] above 10, paid :value[paid]{format=int} over :value[len(months)] months, :value[balance]{format=fixed:0} from :value[start]{format=int}.',
  '',
  ':::when[over]',
  'Over forty.',
  ':::',
  '',
  '$$ \\bar p = {{mean(prices) | fixed:1}} $$',
  '',
].join('\n');

test('a shared document with arrays and the 0.23.0 syntax renders and updates', async ({ page }) => {
  const encoded = await encodeSharePayload({ title: 'Arrays', text: source, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + encoded.payload);
  const root = page.locator('#read-text');
  const paid = root.locator('output[data-active-value="paid"]');
  await expect(root.locator('output[data-active-value="sum(prices)"]')).toHaveText('49.5');
  await expect(root.locator('output[data-active-value="big"]')).toHaveText('2');
  await expect(paid).toHaveText('400');
  await expect(root.locator('output[data-active-value="balance"]')).toHaveText('1,050');
  await expect(root.getByText('Over forty.')).toBeVisible();
  await expect(root.locator('.katex')).toContainText('16.5');
  await root.getByRole('slider', { name: 'Months' }).fill('10');
  await expect(paid).toHaveText('1,000');
  await expect(root.locator('output[data-active-value="len(months)"]')).toHaveText('10');
  await root.getByRole('slider', { name: 'Growth' }).fill('0');
  await expect(root.locator('output[data-active-value="balance"]')).toHaveText('1,000');
  await expect(root.locator('.active-error')).toHaveCount(0);
});

// ActiveMD 0.25.0: a for body can start with "{" or "if" without "do", and an if without else leaves
// the element out, also on a value computed in the body.
const bodies = [
  '```calc',
  'input limit = 10 in 0..40',
  'prices = [12, 30, 7.5]',
  'big = for p in prices if p > limit then p',
  'taxed = for p in prices {',
  '  t = p * 1.2',
  '  if t > limit then t',
  '}',
  '```',
  '',
  ':slider[Limit]{input=limit step=1}',
  '',
  'Above the limit: :value[len(big)] prices, :value[sum(big)] in all; after tax :value[len(taxed)] of them, :value[sum(taxed)]{format=fixed:1}.',
  '',
].join('\n');

test('a shared document with 0.25.0 for bodies filters live', async ({ page }) => {
  const encoded = await encodeSharePayload({ title: 'For bodies', text: bodies, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + encoded.payload);
  const root = page.locator('#read-text');
  await expect(root.locator('output[data-active-value="len(big)"]')).toHaveText('2');
  await expect(root.locator('output[data-active-value="sum(big)"]')).toHaveText('42');
  await expect(root.locator('output[data-active-value="len(taxed)"]')).toHaveText('2');
  await expect(root.locator('output[data-active-value="sum(taxed)"]')).toHaveText('50.4');
  await root.getByRole('slider', { name: 'Limit' }).fill('8');
  await expect(root.locator('output[data-active-value="len(big)"]')).toHaveText('2');
  await expect(root.locator('output[data-active-value="len(taxed)"]')).toHaveText('3');
  await expect(root.locator('output[data-active-value="sum(taxed)"]')).toHaveText('59.4');
  await root.getByRole('slider', { name: 'Limit' }).fill('20');
  await expect(root.locator('output[data-active-value="len(big)"]')).toHaveText('1');
  await expect(root.locator('output[data-active-value="sum(taxed)"]')).toHaveText('36.0');
  await expect(root.locator('.active-error')).toHaveCount(0);
});

// ActiveMD 0.27.0 and 0.28.0: fold accumulates over an array, an array can hold records, and
// arrays compare with ==.
const records = [
  '```calc',
  'input gb = 8 in 0..40',
  'plans = [{ fee: 10, included: 2, extra: 4 }, { fee: 20, included: 10, extra: 2 }, { fee: 45, included: 40, extra: 0 }]',
  'bills = for p in plans do p.fee + max(gb - p.included, 0) * p.extra',
  'cheapest = min(bills)',
  'total = fold t = 0 for b in bills do t + b',
  'same = bills == [34, 20, 45]',
  '```',
  '',
  ':slider[Data]{input=gb step=1}',
  '',
  'Second plan includes :value[plans[1].included] GB. Cheapest :value[cheapest], all :value[total], same :value[same].',
  '',
].join('\n');

test('a shared document with 0.28.0 arrays of records updates live', async ({ page }) => {
  const encoded = await encodeSharePayload({ title: 'Records', text: records, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + encoded.payload);
  const root = page.locator('#read-text');
  await expect(root.locator('output[data-active-value="plans[1].included"]')).toHaveText('10');
  await expect(root.locator('output[data-active-value="cheapest"]')).toHaveText('20');
  await expect(root.locator('output[data-active-value="total"]')).toHaveText('99');
  await expect(root.locator('output[data-active-value="same"]')).toHaveText('1');
  await root.getByRole('slider', { name: 'Data' }).fill('20');
  await expect(root.locator('output[data-active-value="cheapest"]')).toHaveText('40');
  await expect(root.locator('output[data-active-value="total"]')).toHaveText('167');
  await expect(root.locator('output[data-active-value="same"]')).toHaveText('0');
  await expect(root.locator('.active-error')).toHaveCount(0);
});

// ActiveMD 0.29.0: `fold` and `scan` with a record state.
const loops = [
  '```calc',
  'input rate = 0 in 0..24',
  'fn month(s) { bal: s.bal * (1 + rate / 1200) - 100, paid: s.paid + 100 }',
  'start = { bal: 1000, paid: 0 }',
  'last = fold s = start for i in range(1, 3) do month(s)',
  'path = scan s = start for i in range(1, 3) do month(s)',
  '```',
  '',
  ':slider[Rate]{input=rate step=1}',
  '',
  'Left :value[last.bal]{format=fixed:0}, paid :value[last.paid], after one month :value[path[0].bal]{format=fixed:0}, months :value[len(path)].',
  '',
].join('\n');

test('a shared document with 0.29.0 record-state fold and scan updates live', async ({ page }) => {
  const encoded = await encodeSharePayload({ title: 'Loops', text: loops, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + encoded.payload);
  const root = page.locator('#read-text');
  await expect(root.locator('output[data-active-value="last.bal"]')).toHaveText('700');
  await expect(root.locator('output[data-active-value="last.paid"]')).toHaveText('300');
  await expect(root.locator('output[data-active-value="path[0].bal"]')).toHaveText('900');
  await expect(root.locator('output[data-active-value="len(path)"]')).toHaveText('3');
  await root.getByRole('slider', { name: 'Rate' }).fill('12');
  await expect(root.locator('output[data-active-value="last.bal"]')).toHaveText('727');
  await expect(root.locator('output[data-active-value="path[0].bal"]')).toHaveText('910');
  await expect(root.locator('output[data-active-value="last.paid"]')).toHaveText('300');
  await expect(root.locator('.active-error')).toHaveCount(0);
});

// ActiveMD 0.30.0: a table from computed rows (rows=), after a from row.
const tableRows = [
  '```calc',
  'input stop = 2 in 0..10',
  'fn month(s) { n: s.n + 1, bal: s.bal - 100 }',
  'start = { n: 0, bal: 1000 }',
  'path = scan s = start for i in range(1, 5) do month(s)',
  '```',
  '',
  ':slider[Stop]{input=stop step=1}',
  '',
  ':::table[Months]{from=start rows=path until="row.n >= stop" limit=10 format=int}',
  '::col[Month]{value=row.n}',
  '::col[Balance]{value=row.bal}',
  ':::',
  '',
].join('\n');

test('a shared document with a 0.30.0 rows= table follows an input', async ({ page }) => {
  const encoded = await encodeSharePayload({ title: 'Rows', text: tableRows, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + encoded.payload);
  const root = page.locator('#read-text');
  const rows = root.locator('.active-table tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.last()).toContainText('800');
  await root.getByRole('slider', { name: 'Stop' }).fill('10');
  await expect(rows).toHaveCount(6);
  await expect(rows.last()).toContainText('500');
  await expect(root.locator('.active-table .active-chart-status')).toBeHidden();
  await expect(root.locator('.active-error')).toHaveCount(0);
});

// ActiveMD 0.46.0: record patterns in parameters, loops and fold, and `_` as a placeholder.
const patterns = [
  '```calc',
  'input k = 2 in 1..5',
  'pts = [{ x: 1, y: 10 }, { x: -2, y: 20 }, { x: 3, y: 30 }]',
  'fn scale({ x, y: _ }, _) x * k',
  'ys = for { x, y } in pts if x > 0 then y',
  'total = fold s = 0 for { x, y } in pts do s + x * y',
  'sums = fold { n, t } = { n: 0, t: 0 } for { y } in pts do { n: n + 1, t: t + y }',
  'reps = sum(for _ in range(1, k) do 1)',
  'first = scale(pts[0], 99)',
  '```',
  '',
  ':slider[Scale]{input=k step=1}',
  '',
  'Kept :value[sum(ys)], total :value[total], count :value[sums.n] of :value[sums.t], reps :value[reps], first :value[first].',
  '',
].join('\n');

test('a shared document with 0.46.0 record patterns and _ updates live', async ({ page }) => {
  const encoded = await encodeSharePayload({ title: 'Patterns', text: patterns, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + encoded.payload);
  const root = page.locator('#read-text');
  await expect(root).toContainText('Kept 40, total 60, count 3 of 60, reps 2, first 2.');
  await root.getByRole('slider', { name: 'Scale' }).fill('4');
  await expect(root).toContainText('reps 4, first 4.');
  await expect(root.locator('.active-error')).toHaveCount(0);
});
