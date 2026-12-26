import { describe, expect, it } from 'vitest';
import { DIFF_MAX_CHARS, diffText, foldSame, type DiffPart } from './text-diff';

const side = (parts: DiffPart[] | undefined, kind: 'old' | 'new'): string => parts!.filter(part => part.kind !== (kind === 'old' ? 'new' : 'old')).map(part => part.text).join('');
const marked = (parts: DiffPart[] | undefined): string => parts!.map(({ kind, text }) => kind === 'same' ? text : kind === 'old' ? `[-${text}-]` : `{+${text}+}`).join('');

describe('diffText (#37)', () => {
  it.each([
    ['a word in a long paragraph', 'Один два три четыре пять.\nВторая строка.\n', 'Один два шесть четыре пять.\nВторая строка.\n', 'Один два [-три-]{+шесть+} четыре пять.\nВторая строка.\n'],
    ['added and removed lines', 'a\nb\nc\n', 'a\nc\nd\n', 'a\n[-b\n-]c\n{+d\n+}'],
    ['neighbouring replaced words together', 'The quick brown fox jumps high', 'The slow red fox jumps high', 'The [-quick brown-]{+slow red+} fox jumps high'],
    ['unrelated blocks as a whole', 'alpha beta gamma', 'один два три', '[-alpha beta gamma-]{+один два три+}'],
    ['a missing last newline', 'a\nконец', 'a\nконец\n', 'a\nконец{+\n+}'],
    ['a paragraph split in two', 'Первое предложение. Второе предложение.', 'Первое предложение.\n\nВторое предложение.', 'Первое предложение.[- -]{+\n\n+}Второе предложение.'],
    ['an added first text', '', 'новый', '{+новый+}'],
    ['a deleted text', 'старый', '', '[-старый-]'],
  ])('shows %s', (_, before, after, expected) => {
    expect(marked(diffText(before, after))).toBe(expected);
  });

  it('gives one unchanged part for equal texts and nothing for empty ones', () => {
    expect(diffText('то же\n', 'то же\n')).toEqual([{ kind: 'same', text: 'то же\n' }]);
    expect(diffText('', '')).toEqual([]);
  });

  it('always contains both texts exactly', () => {
    let seed = 7;
    const random = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const pieces = ['слово', 'ёж', ' ', '  ', '\n', '\n\n', '.', '— ', '🙂', '👩‍👩‍👧', 'и\u0306', '\ud800', '12', 'don’t', '\t', '\r\n'];
    const text = (): string => Array.from({ length: random(40) }, () => pieces[random(pieces.length)]).join('');
    for (let i = 0; i < 500; i++) {
      const before = text(), after = random(3) ? before.slice(0, random(before.length + 1)) + text() + before.slice(random(before.length + 1)) : text();
      const parts = diffText(before, after);
      expect(side(parts, 'old')).toBe(before);
      expect(side(parts, 'new')).toBe(after);
      expect(parts!.every((part, at) => part.text && part.kind !== parts![at - 1]?.kind)).toBe(true);
    }
  });

  it('gives up on texts that are too large, but not on a small change in a long one', () => {
    expect(diffText('x'.repeat(DIFF_MAX_CHARS + 1), 'y')).toBeUndefined();
    const lines = (word: string, count: number): string => Array.from({ length: count }, (_, i) => `${word} ${i}\n`).join('');
    expect(diffText(lines('a', 5_000), lines('b', 5_000))).toBeUndefined();
    const long = lines('строка', 20_000);
    expect(marked(diffText(long + 'старый конец\n', long + 'новый конец\n')).slice(long.length)).toBe('[-старый-]{+новый+} конец\n');
    // One very long line without sentences: too many words for a table, so it is shown as a whole.
    const words = (start: string, end: string): string => start + ' слово разное'.repeat(3_000) + end;
    const parts = diffText(words('a', 'b'), words('c', 'd'));
    expect(parts!.map(part => part.kind)).toEqual(['old', 'new']);
  });

  it('marks the changed words of a paragraph too long for one word table', () => {
    const middle = Array.from({ length: 600 }, (_, i) => `Это предложение номер ${i} без изменений. `).join('');
    const parts = diffText(`Старое начало здесь. ${middle}Конец был такой.\n`, `Новое начало здесь. ${middle}Конец стал такой!\n`);
    expect(marked(parts)).toBe(`[-Старое-]{+Новое+} начало здесь. ${middle}Конец [-был-]{+стал+} такой[-.-]{+!+}\n`);
  });

  it('contains long paragraphs exactly too, and stays within its tables', () => {
    const pieces = ['слово ', 'два', '. ', '!', '…', ' 3.14 ', '\n', '🙂', '?! '];
    let seed = 3;
    const random = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const text = (length: number): string => Array.from({ length }, () => pieces[random(pieces.length)]).join('');
    for (let i = 0; i < 10; i++) {
      const long = text(6_000), before = text(20) + long + text(20), after = text(20) + long + text(20);
      const parts = diffText(before, after);
      expect(side(parts, 'old')).toBe(before);
      expect(side(parts, 'new')).toBe(after);
    }
  });
});

describe('foldSame (#37)', () => {
  const lines = (count: number): string => Array.from({ length: count }, (_, i) => `${i}\n`).join('');
  it('keeps the lines next to changes', () => {
    expect(foldSame(lines(10), false, false)).toEqual({ head: '0\n1\n', hidden: 6, tail: '8\n9\n' });
    expect(foldSame(lines(10), true, false)).toEqual({ head: '', hidden: 8, tail: '8\n9\n' });
    expect(foldSame(lines(10), false, true)).toEqual({ head: '0\n1\n', hidden: 8, tail: '' });
    expect(foldSame(lines(6), false, false)).toBeUndefined();
  });
});
