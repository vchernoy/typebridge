import { describe, expect, it } from 'vitest';
import { fitTitle, wrapText } from './preview-card';

// One unit per character, so widths are easy to reason about.
const measure = (line: string) => [...line].length;

describe('preview card text layout (#514)', () => {
  it('wraps words onto lines and reports whether everything fit', () => {
    expect(wrapText('Bitcoin and taxes in 2026', measure, 12, 3)).toEqual({ lines: ['Bitcoin and', 'taxes in', '2026'], fits: true });
    expect(wrapText('one two three four five six', measure, 7, 2)).toEqual({ lines: ['one two', 'three…'], fits: false });
  });

  it('splits a word longer than a line', () => {
    expect(wrapText('Налогооптимизация', measure, 8, 3).lines).toEqual(['Налогооп', 'тимизаци', 'я']);
  });

  it('keeps an ellipsis line within the width', () => {
    const { lines } = wrapText('aaaa bbbb cccc', measure, 4, 2);
    expect(lines).toEqual(['aaaa', 'bbb…']);
    expect(lines.every((line) => measure(line) <= 4)).toBe(true);
  });

  it('picks the largest title size that fits, else the smallest with an ellipsis', () => {
    const measureAt = (size: number) => (line: string) => [...line].length * size;
    expect(fitTitle('Short', measureAt, 1040).size).toBe(76);
    const long = fitTitle('word '.repeat(60), measureAt, 1040);
    expect(long.size).toBe(48);
    expect(long.lines).toHaveLength(3);
    expect(long.lines[2].endsWith('…')).toBe(true);
  });
});
