import { expect, it } from 'vitest';
import { changeSummary, sizeText } from './history-dialog';

it('says how long a version is and how it differs from the one before (#37)', () => {
  const number = (value: number): string => value.toLocaleString();
  expect(sizeText({ size: 2 }, undefined)).toBe('1 character');
  expect(sizeText({ size: 12_000 }, { size: 10_000 })).toBe(`${number(6_000)} characters, +${number(1_000)}`);
  expect(sizeText({ size: 100 }, { size: 170 })).toBe('50 characters, −35');
  expect(sizeText({ size: 100 }, { size: 100 })).toBe('50 characters, same length');
});

it('counts what changed since a version (#37)', () => {
  expect(changeSummary([{ kind: 'same', text: 'abc' }])).toBe('The text is the same as now.');
  expect(changeSummary([{ kind: 'old', text: 'ab' }, { kind: 'new', text: 'c' }, { kind: 'same', text: 'x' }, { kind: 'new', text: 'de' }]))
    .toMatch(/^Since this version: 3 characters added, 2 removed\./);
});
