import { expect, it } from 'vitest';
import { canonicalInputs } from './saved-inputs';

it('compares saved parameters and nested record fields independently of insertion order', () => {
  const values = canonicalInputs([['weights', [3, 1, 3]], ['plan', { x: 1, nested: { y: 2, z: 3 } }]]);
  expect(canonicalInputs([['plan', { nested: { z: 3, y: 2 }, x: 1 }], ['weights', [3, 1, 3]]])).toBe(values);
  expect(canonicalInputs([['plan', { nested: { z: 3, y: 2 }, x: 1 }], ['weights', [3, 3, 1]]])).not.toBe(values);
});
