import { describe, expect, it } from 'vitest';
import { draftListName, firstMarkdownHeading } from './draft-list';

describe('setext document names', () => {
  it.each([
    ['Heading\n===', 'Heading'],
    ['<!--\nNot a heading\n---\n-->\n# Actual', 'Actual'],
    ['<script>\nNot a heading\n---\n</script>\n# Actual', 'Actual'],
    ['[ref]: /url\nTitle\n===\n# Later', 'Title'],
    ['[ref]: /url\n  "Reference title"\nTitle\n===', 'Title'],
    ['# **Authored** [link](url) #', '**Authored** [link](url)'],
    ['Heading\r\n---\r\nBody', 'Heading'],
    ['  First line\nsecond line\n  ===  ', 'First line second line'],
    ['Intro\n\nTitle\n---\n# Later', 'Title'],
    ['Intro\n***\nTitle\n===', 'Title'],
    ['Intro\n___\nTitle\n---', 'Title'],
    ['Intro\n* * *\nTitle\n===\n# Later', 'Title'],
    ['Intro\n_ _ _\nTitle\n===', 'Title'],
    ['Intro\n- - -\nTitle\n===', 'Title'],
    ['Release notes\n2. Background\n---\n# Later', 'Release notes 2. Background'],
    ['Release notes\n1. Background\n---\n# Later', 'Later'],
    ['First\n    second\n---\n# Later', 'First second'],
    ['> Quote\ncontinuation\n---\n# Actual', 'Actual'],
    ['- Item\ncontinuation\n---\n# Actual', 'Actual'],
    ['> Quote\ncontinuation\n\nActual\n===', 'Actual'],
    ['# First\n\nSecond\n===', 'First'],
    ['```md\nFake\n===\n```\nReal\n---', 'Real'],
    ['~~~\nFake\n---\n~~~\n# Real', 'Real'],
  ])('uses the first heading in %j', (text, name) => {
    expect(firstMarkdownHeading(text)).toBe(name);
  });
  it.each(['---', '===', 'Text\n\n---', '    Code\n---', '> Quote\n---', '- Item\n---', '1. Item\n---'])('ignores non-heading underlines in %j', text => {
    expect(firstMarkdownHeading(text)).toBe('');
  });
  it('derives only Markdown placeholder names and preserves explicit names', () => {
    const text = 'Queue recovery\n===\nBody';
    expect(draftListName({ title: 'Untitled document 2', text, format: 'markdown' })).toBe('Queue recovery');
    expect(draftListName({ title: 'My chosen title', text, format: 'markdown' })).toBe('My chosen title');
    expect(draftListName({ title: 'Untitled document', text: 'Intro\n\nQueue recovery\n===', format: 'plain' })).toBe('Intro');
  });
});
