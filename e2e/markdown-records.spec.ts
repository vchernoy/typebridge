import { test, expect } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';

// ActiveMD 0.22.0: functions take and return records, `with` derives one, `==` compares two.
const source = [
  '```calc',
  'input rate = 5 in 0..20',
  'input add = 1200 in 0..10000',
  'fn year(prev) {',
  '  earned = prev.balance * rate / 100',
  '  prev with { balance: prev.balance + earned + add, paid: prev.paid + add }',
  '}',
  'y0 = { balance: 10000, paid: 10000 }',
  'y1 = year(y0)',
  'y2 = year(y1)',
  'same = year(y0) == y1',
  '```',
  '',
  ':slider[Growth]{input=rate step=1} :edit[Added]{input=add step=100}',
  '',
  'Year 2: :value[y2.balance]{format=fixed:0}, paid :value[y2.paid]{format=fixed:0}, next :value[year(y2).balance]{format=fixed:0}.',
  '',
  ':::when[same]',
  'Records compare equal.',
  ':::',
  '',
  '$$ B_2 = {{y2.balance | fixed:0}} $$',
  '',
].join('\n');

test('a shared document with record functions renders and updates', async ({ page }) => {
  const encoded = await encodeSharePayload({ title: 'Records', text: source, format: 'markdown', view: 'rendered', edit: false });
  if (!encoded.ok) throw new Error('Share encoding failed');
  await page.goto('/read.html#doc=' + encoded.payload);
  const root = page.locator('#read-text');
  const balance = root.locator('output[data-active-value="y2.balance"]');
  await expect(balance).toHaveText('13,485');
  await expect(root.locator('output[data-active-value="y2.paid"]')).toHaveText('12,400');
  await expect(root.locator('output[data-active-value="year(y2).balance"]')).toHaveText('15,359');
  await expect(root.getByText('Records compare equal.')).toBeVisible();
  await expect(root.locator('.katex')).toContainText('13,485');
  await root.getByRole('slider', { name: 'Growth' }).fill('0');
  await expect(balance).toHaveText('12,400');
  await expect(root.locator('.katex')).toContainText('12,400');
  await expect(root.locator('.active-error')).toHaveCount(0);
});
