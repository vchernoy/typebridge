import { describe, expect, it } from 'vitest';
import { draftListName } from '../src/editor/draft-list';

const nameOf = (text: string) => draftListName({ title: 'Untitled document', text, format: 'markdown' });

describe('Markdown names without a # heading', () => {
  it.each([
    ['Queue recovery\n===\n\nBody', 'Queue recovery'],
    ['Queue recovery\n---\n\nBody', 'Queue recovery'],
    ['\n\n  Plain first line\nsecond', 'Plain first line'],
    ['---\ntitle: x\n---\nAfter front matter', 'After front matter'],
    ['```js\nconst a = 1;\n```\nAfter code', 'After code'],
    ['~~~\ncode\n~~~\nAfter tildes', 'After tildes'],
    ['<!-- note\nstill note -->\nAfter comment', 'After comment'],
    ['<!-- one line -->\nAfter comment', 'After comment'],
    ['<!--\n```\n-->\nVisible title', 'Visible title'],
    ['```\n<!--\n```\nAfter code with a comment opener', 'After code with a comment opener'],
    ['<div align="center">\n</div>\nAfter tags', 'After tags'],
    ['::grid{cols=2}\nAfter directive', 'After directive'],
    ['***\n\n===\nAfter rules', 'After rules'],
    ['$$\nx^2\n$$\nAfter math', 'After math'],
    ['$$ x^2 $$\nAfter math', 'After math'],
    ['$$x$$ starts a line', '$$x$$ starts a line'],
    ['> Quoted start', 'Quoted start'],
    ['- [ ] First task', 'First task'],
    ['1. First item', 'First item'],
    ['**Bold** start', 'Bold start'],
    ['## `Plan` with [links](https://a.example) ##', 'Plan with links'],
    ['Write to <me@example.com>', 'Write to me@example.com'],
    ['<me@example.com>', 'me@example.com'],
    ['<https://a.example/_x_>\nSecond line', 'https://a.example/_x_'],
    ['<div align="center">\n</div>\n<tel:+1-555>', 'tel:+1-555'],
    ['See [the docs][d]\n\n[d]: https://a.example', 'See the docs'],
    ['# ![](logo.png)\n\nMy project', 'My project'],
    ['# {{total}}\n\nMonthly total', 'Monthly total'],
    ['Plan | Price\n---|---\nBasic | 10', 'Plan Price'],
  ])('names %j', (text, name) => {
    expect(nameOf(text)).toBe(name);
  });

  it.each(['', '\n\n', '```\nonly code\n```', '---\n---', '<!-- only a comment -->', '===\n---', '![](logo.png)', '[d]: https://a.example'])('finds nothing in %j', text => {
    expect(nameOf(text)).toBe('Untitled document');
  });

  it('prefers a # heading, then the first line; keeps explicit names; plain text unchanged', () => {
    expect(draftListName({ title: 'Untitled document', text: 'Intro\n\n# Heading', format: 'markdown' })).toBe('Heading');
    expect(draftListName({ title: 'Untitled document 2', text: 'Title\n===\nBody', format: 'markdown' })).toBe('Title');
    expect(draftListName({ title: 'Untitled document', text: '```\ncode\n```', format: 'markdown' })).toBe('Untitled document');
    expect(draftListName({ title: 'My name', text: 'Title\n===', format: 'markdown' })).toBe('My name');
    expect(draftListName({ title: 'Untitled document', text: '```\ncode\n```', format: 'plain' })).toBe('```');
  });

  it('looks for words only so far, so a long text without any stays quick to list', () => {
    const name = (lines: number) => draftListName({ title: 'Untitled document', format: 'markdown', text: ':value[x]\n\n'.repeat(lines) + 'Late words' });
    expect(name(10)).toBe('Late words');
    expect(name(3000)).toBe('Untitled document');
  });

  it('caps long lines', () => {
    const name = draftListName({ title: 'Untitled document', text: 'x'.repeat(100), format: 'markdown' });
    expect(name.length).toBe(60);
    expect(name.endsWith('…')).toBe(true);
  });

  const name = (text: string) => draftListName({ title: 'Untitled document', text, format: 'markdown' });

  it('finds closing marks anywhere in a very long line (#629)', () => {
    const far = 'x '.repeat(60_000);
    for (const line of [`<!-- ${far}--> ${far}`, `$$ ${far}$$ ${far}`]) expect(name(line + '\n\nAfter it')).not.toBe('Untitled document');
    expect(name(`<!-- ${far}--> ${far}\n\nAfter it`)).toBe('After it');
  });

  it('reads a heading line with long runs of spaces quickly (#629)', () => {
    const start = performance.now();
    expect(name('# ' + 'words '.repeat(10_000) + ' '.repeat(60_000) + 'x')).toMatch(/^words words/);
    expect(name('# ' + ' '.repeat(3000) + '\u2028x')).toBe('x');
    expect(performance.now() - start).toBeLessThan(1500);
  });
});
