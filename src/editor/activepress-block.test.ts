import { describe, expect, it } from 'vitest';
import { createProcessor } from '@vchernoy/remark-active';
import { ACTIVEPRESS_MAX_BYTES, activePressBlock } from './activepress-block';

const made = (text: string) => {
  const result = activePressBlock(text);
  if (!result.ok) throw new Error(result.reason);
  return result;
};
/** The block pasted between two paragraphs, as an author would, and parsed as Markdown. */
const pasted = (text: string) => createProcessor().parse(`Before\n\n${made(text).block}\n\nAfter\n`).children;

describe('the ActivePress block (#508)', () => {
  it.each([
    ['a calc fence', '# T\n\n```calc\ninput x = 1 in 0..5\n```\n\n:value[x]'],
    ['a four-backtick fence', '````markdown\n```calc\nx = 1\n```\n````'],
    ['a longer run', 'text ``````` text\n\n`````\n`````'],
    ['indented closing candidates', '````\n   ````\n  `````\n ``````\n'],
    ['tilde fences', '~~~~\n````\n~~~~'],
    ['braces and backslashes', '{x} <T a={1}> \\{ \\\\ $\\frac{1}{2}$ import a from "b"'],
    ['Cyrillic and emoji', 'Привет, мир 👩‍🏫\n\nё'],
    ['blank lines and spaces around', '\n\n  text  \n\n\n'],
    ['one trailing line break', 'text\n'],
    ['no trailing line break', 'text'],
  ])('gives back exactly the source with %s', (_name, source) => {
    const [before, block, after, ...rest] = pasted(source);
    expect([before.type, after.type, rest]).toEqual(['paragraph', 'paragraph', []]);
    expect(block).toMatchObject({ type: 'code', lang: 'active-md', meta: null, value: source });
  });

  it('uses at least four backticks, and one more than the longest run inside', () => {
    expect(made('text').block).toBe('````active-md\ntext\n````');
    expect(made('```\n```').block).toMatch(/^````active-md\n[^]*\n````$/);
    expect(made('a ```` b').block).toMatch(/^`````active-md\n[^]*\n`````$/);
  });

  it('turns every line ending into LF', () => {
    expect(made('a\r\nb\rc\n\r\n').block).toBe('````active-md\na\nb\nc\n\n\n````');
    expect(pasted('a\r\nb\rc')[1]).toMatchObject({ value: 'a\nb\nc' });
  });

  it('accepts exactly 128 KiB of UTF-8 and refuses one byte more', () => {
    expect(ACTIVEPRESS_MAX_BYTES).toBe(131_072);
    const emoji = '😀'.repeat(ACTIVEPRESS_MAX_BYTES / 4);
    expect(made(emoji).bytes).toBe(ACTIVEPRESS_MAX_BYTES);
    expect(activePressBlock(emoji + 'a')).toEqual({ ok: false, reason: 'too-large', bytes: ACTIVEPRESS_MAX_BYTES + 1 });
    const cyrillic = 'я'.repeat(ACTIVEPRESS_MAX_BYTES / 2);
    expect(made(cyrillic).bytes).toBe(ACTIVEPRESS_MAX_BYTES);
    expect(activePressBlock(cyrillic + 'я')).toMatchObject({ ok: false, bytes: ACTIVEPRESS_MAX_BYTES + 2 });
    // CRLF counts as the one byte that is copied.
    expect(made('a\r\n'.repeat(ACTIVEPRESS_MAX_BYTES / 2)).bytes).toBe(ACTIVEPRESS_MAX_BYTES);
  });

  it('names the line of a character that cannot be copied unchanged', () => {
    expect(activePressBlock('one\r\ntwo\0')).toEqual({ ok: false, reason: 'character', line: 2 });
    expect(activePressBlock('\ud83d')).toEqual({ ok: false, reason: 'character', line: 1 });
    expect(activePressBlock('a\nb\n\ude00 c')).toEqual({ ok: false, reason: 'character', line: 3 });
    expect(activePressBlock('😀').ok).toBe(true);
  });
});
