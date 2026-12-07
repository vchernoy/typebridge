import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { evaluate, parse } from '@vchernoy/calc';
import { renderActive } from '@vchernoy/remark-active';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const matrix = (fields: Record<string, number[]>): Record<string, number>[] => Object.entries(fields).reduce<Record<string, number>[]>((rows, [key, values]) => rows.flatMap(row => values.map(value => ({ ...row, [key]: value }))), [{}]);
for (const [name, cases, locals] of [
  ['phone-plans', matrix({ gb: [0, 5, 8, 40], basicFee: [0, 10, 100], included: [0, 5, 40], extraPrice: [0, 3, 20], unlimitedFee: [0, 25, 100] }), ['extra', 'feeGap']],
  ['trip-budget', matrix({ travelers: [1, 2, 8], nights: [1, 3, 14], travel: [0, 40, 120], roomRate: [40, 80, 140] }), []],
] as const) {
  it(`${name}: preserves existing numeric outputs across ${cases.length} combinations`, () => {
    const before = parse([{ id: 'baseline', text: read(`./fixtures/example-baselines/${name}.calc`) }]);
    const source = read(`../docs/examples/${name}.md`);
    const after = parse([{ id: 'rewritten', text: /```calc\n([\s\S]*?)\n```/.exec(source)![1]! }]);
    expect(before.diagnostics).toEqual([]); expect(after.diagnostics).toEqual([]);
    for (const local of locals) expect(after.names.has(local), `${name}: ${local} stays local`).toBe(false);
    expect(renderActive(source).messages).toEqual([]);
    for (const values of cases) {
      const expected = evaluate(before, new Map(Object.entries(values)));
      const actual = evaluate(after, new Map(Object.entries(values)));
      for (const [key, result] of expected) {
        if ((locals as readonly string[]).includes(key)) continue;
        expect(result.kind, key).toBe('value');
        expect(actual.get(key), `${name}: ${key} ${JSON.stringify(values)}`).toEqual(result);
      }
    }
  });
}
