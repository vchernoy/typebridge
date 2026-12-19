import { describe, expect, it } from 'vitest';
import { inspectInputSnapshot } from './input-snapshot';
import { INPUT_BYTES, INPUT_LIMIT } from './reader-values';
describe('untrusted numeric input snapshot', () => {
  it('copies finite model-only/visible pairs without object-key semantics', () => {
    const values: [string, number][] = [['x', 7], ['seed', 0], ['__proto__', -2]];
    const checked = inspectInputSnapshot({ version: 1, values, history: 'excluded' });
    expect(checked).toEqual({ ok: true, snapshot: { version: 1, values } });
    values[0][1] = 99;
    expect(checked.ok && checked.snapshot.values[0][1]).toBe(7);
    expect(inspectInputSnapshot({ version: 1, values: [] })).toEqual({ ok: true, snapshot: { version: 1, values: [] } });
  });
  it.each([null, [], {}, { version: '1', values: [] }, { version: 0, values: [] },
    { version: 1, values: [['x', '7']] }, { version: 1, values: [['x', null]] },
    { version: 1, values: [['x', NaN]] }, { version: 1, values: [['x', Infinity]] },
    { version: 1, values: [['x', {}]] }, { version: 1, values: [['', 7]] },
    { version: 1, values: [['x', 1], ['x', 2]] }, { version: 1, values: [['x', 1, 2]] },
  ].map(value => [value]))('refuses malformed schema %j', value => {
    expect(inspectInputSnapshot(value)).toEqual({ ok: false, reason: 'malformed' });
  });
  it('distinguishes future versions and count/name/UTF-8 bounds', () => {
    expect(inspectInputSnapshot({ version: 4, values: [] })).toEqual({ ok: false, reason: 'version' });
    for (const values of [Array.from({ length: INPUT_LIMIT + 1 }, (_, i) => ['v' + i, i]), [['x'.repeat(129), 1]],
      Array.from({ length: INPUT_LIMIT }, (_, i) => ['界'.repeat(120) + i, i])]) {
      expect(inspectInputSnapshot({ version: 1, values })).toEqual({ ok: false, reason: 'too-large' });
    }
    const values = Array.from({ length: INPUT_LIMIT }, (_, i): [string, number] => ['v' + i, i]);
    expect(inspectInputSnapshot({ version: 1, values }).ok).toBe(true);
    // A multibyte envelope can fit the pair-only budget but exceed it once wrapped.
    const near = Array.from({ length: INPUT_LIMIT }, (_, i): [string, number] => ['界'.repeat(80) + i, i]);
    for (let n = 0; new TextEncoder().encode(JSON.stringify({ version: 1, values: near })).byteLength <= INPUT_BYTES; n++) near[n % near.length][0] += 'a';
    expect(new TextEncoder().encode(JSON.stringify(near)).byteLength).toBeLessThanOrEqual(INPUT_BYTES);
    expect(inspectInputSnapshot({ version: 1, values: near })).toEqual({ ok: false, reason: 'too-large' });
  });
});

describe('structured snapshots (#543)', () => {
  const check = (value: unknown) => inspectInputSnapshot({ version: 2, values: [['lots', value]] });
  it('preserves sequence order, repeats, empty arrays and nested record fields', () => {
    const lots = [{ fund: 2, qty: 4, series: [[1], []] }, { fund: 2, qty: 4, series: [[1], []] }];
    const snapshot = { version: 2, values: [['lots', lots]] };
    const captured = check(lots);
    expect(captured).toEqual({ ok: true, snapshot });
    lots[0].series[0][0] = 99;
    expect(captured.ok && JSON.stringify(captured.snapshot)).not.toContain('99');
    expect(check([3, 1, 3])).toEqual({ ok: true, snapshot: { version: 2, values: [['lots', [3, 1, 3]]] } });
    expect(inspectInputSnapshot({ ...snapshot, version: 1 }).ok).toBe(false);
    expect(inspectInputSnapshot({ version: 2, values: [] }).ok).toBe(false);
  });
  it('bounds recursion, array slots, payload, fields and every numeric leaf before restore', () => {
    const cycle: unknown[] = []; cycle.push(cycle);
    for (const value of [cycle, new Array(257).fill(1), new Array(10).fill(new Array(200).fill(1)),
      { x: [1, NaN] }, [1, { price: Infinity }], { x: [null] }, ['1'], [false], new Date(), {},
      Array.from({ length: 240 }, () => ({ ['界'.repeat(110)]: 1 }))]) expect(check(value).ok).toBe(false);
    expect(check([]).ok).toBe(true);
  });
});

it('round-trips ordinary numeric fields even with prototype-sensitive names and refuses accessors', () => {
  const snapshot = { version: 2, values: [['r', { ['__proto__']: 1, toJSON: 2, toString: 3 }]] };
  expect(inspectInputSnapshot(snapshot)).toEqual({ ok: true, snapshot });
  const fields = { get n(): number { throw new Error('no getter calls'); } };
  expect(inspectInputSnapshot({ version: 2, values: [['r', fields]] }).ok).toBe(false);
});

it('requires version 3 for text leaves and validates decoded UTF-8', () => {
  const values = [['ticker', 'SPY'], ['lots', [{ name: 'Вклад 😀' }]]];
  const snapshot = { version: 3, values };
  expect(inspectInputSnapshot(snapshot)).toEqual({ ok: true, snapshot });
  expect(inspectInputSnapshot({ version: 2, values }).ok).toBe(false);
  for (const bad of ['\ud800', '😀'.repeat(1025)])
    expect(inspectInputSnapshot({ version: 3, values: [['name', bad]] }).ok).toBe(false);
});
