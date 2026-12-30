import { describe, expect, it } from 'vitest';
import { holdsActiveMarkdown } from './active-markdown';

describe('holdsActiveMarkdown (#764)', () => {
  it.each([
    ['a calc block', 'Loan\n\n```calc\ninput x = 3\n```\n'],
    ['a calc block with Windows line ends', '```calc\r\nx = 3\r\n```'],
    ['a tilde calc block with more words after it', '~~~~ calc title\nx = 3\n~~~~~'],
    ['a calc block after another code block', '```js\nlet a;\n```\n```calc\nx = 3\n```'],
    ['a control on its own line', '::slider[Amount]{input=x}'],
    ['a control in a sentence', 'Amount: :edit{input=x}, total :value[y].'],
    ['a control right after a word', 'Total:value[y]'],
    ['choices', ':::radio[Delivery]{input=delivery}\n::option[Post]{value=5}\n:::'],
    ['a container without attributes', '> :::details\n> text'],
  ])('accepts %s', (_name, text) => {
    expect(holdsActiveMarkdown(text)).toBe(true);
  });

  it.each([
    ['empty text', ''],
    ['ordinary prose', 'Note: buy milk. Time: 10:30, ratio 3:4 :-) see https://example.com/a:b[1]'],
    ['Markdown without anything live', '# Title\n\n- **bold** `code`\n\n```js\nx = 1\n```'],
    ['a calc block that is still being typed', '```calc\ninput x = 3\n'],
    ['a directive that is still being typed', 'Amount :slider[Amo'],
    ['a longer word after the fence', '```calculate\nx\n```'],
    ['inline code that looks like a fence', '```calc```\n```calc```'],
    ['a directive quoted in another code block', '```md\n:value[y]\n```calc\n::edit{input=x}\n```'],
    ['an escaped directive', '\\:value[y]'],
    ['an unknown name in a sentence', 'the :name[x] placeholder'],
    ['C++ and address syntax', '::std::cout << x;\n::1\n::ffff:0:0'],
  ])('ignores %s', (_name, text) => {
    expect(holdsActiveMarkdown(text)).toBe(false);
  });

  it('stays quick on long crafted lines', () => {
    const started = performance.now();
    for (const line of ['`'.repeat(1_000_000) + 'x`', ':value['.repeat(150_000), '>'.repeat(1_000_000), ' '.repeat(1_000_000) + 'x', ':::' + 'a'.repeat(1_000_000) + '!']) {
      expect(holdsActiveMarkdown(line)).toBe(false);
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
