import { describe, expect, it } from 'vitest';
import { readerInputs, INPUT_LIMIT, INPUT_BYTES } from './shared-input-state';
describe('bounded numeric reader envelope', () => {
  it('accepts finite numeric pairs as a Map, without object/prototype semantics', () => {
    expect(readerInputs([['x', 5], ['seed', 0], ['__proto__', -2]] )).toEqual(new Map([['x', 5], ['seed', 0], ['__proto__', -2]]));
  });
  it('preserves numeric-looking strings', () => { expect(readerInputs([['x','5']])).toEqual(new Map([['x','5']])); });
  it.each([undefined, null, {}, [['x', NaN]], [['x', Infinity]], [['x', true]], [['x', {}]], [['x', 1], ['x', 2]], [['', 1]], [['x'.repeat(129), 1]], [['x', 1, 2]]].map(value => [value]))('rejects malformed snapshots %j', value => {
    expect(readerInputs(value)).toBeUndefined();
  });
  it('bounds count and UTF-8 bytes independently without traversing arbitrary graphs', () => {
    expect(readerInputs(Array.from({ length: INPUT_LIMIT + 1 }, (_, i) => ['v' + i, i]))).toBeUndefined();
    const pairs = Array.from({ length: INPUT_LIMIT }, (_, i) => ['界'.repeat(120) + i, i]);
    expect(new TextEncoder().encode(JSON.stringify(pairs)).byteLength).toBeGreaterThan(INPUT_BYTES);
    expect(readerInputs(pairs)).toBeUndefined();
    const cyclic: unknown[] = []; cyclic.push(cyclic);
    expect(readerInputs(cyclic)).toBeUndefined();
    expect(readerInputs([['x', -0], ['y', 1e300]])).toEqual(new Map([['x', -0], ['y', 1e300]]));
  });
});
