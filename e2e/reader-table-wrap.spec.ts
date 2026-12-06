import { test, expect } from '@playwright/test';
import { encodeSharePayload } from '../src/editor/share-link';

// A wide money table, like a year-by-year schedule: numbers must stay whole and
// the table scrolls sideways instead of squeezing columns to one character.
const header = '| age | income | dependent | 8615 | standard deduction | balance before conversion | Roth Conversion | taxable | tax |';
const row = (age: number) => `| ${age} | $10,000 | 1 | 1 | $10,450 | $227,996 | $275,935 | $207,875 | $41,024 |`;
const source = [header, '|' + '---|'.repeat(9), ...[18, 19, 20, 23].map(row)].join('\n');

for (const surface of ['reader', 'editor']) for (const width of [390, 900]) {
  test(`${surface} table cells keep numbers whole at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    if (surface === 'reader') {
      const payload = await encodeSharePayload({ title: 'Table', text: source, format: 'markdown', view: 'rendered', edit: false });
      if (!payload.ok) throw new Error('Share encoding failed');
      await page.goto('/read.html#doc=' + payload.payload);
    } else {
      await page.goto('/editor.html');
      await page.locator('#editor').fill(source);
      await page.locator('#doc-menu-open').click();
      await page.locator('#document-format').selectOption('markdown');
      await page.locator('#doc-menu-open').click();
      await page.locator('#document-view-preview').click();
    }
    const root = page.locator(surface === 'reader' ? '#read-text' : '#rendered-document');
    const table = root.locator('table');
    await expect(table).toBeVisible();
    // Every body cell is one word ("$227,996", "23"): one line box means it did not split.
    const lines = await table.locator('tbody td').evaluateAll(cells => cells.map(cell => {
      const range = document.createRange(); range.selectNodeContents(cell);
      return { text: cell.textContent, lines: new Set(Array.from(range.getClientRects(), r => Math.round(r.top))).size };
    }));
    for (const cell of lines) expect(cell, cell.text ?? '').toMatchObject({ lines: 1 });
    // Overflow stays inside the table's own scroller; the page never scrolls sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    if (width === 390) expect(await table.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  });
}
