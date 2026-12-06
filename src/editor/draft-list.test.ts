import { describe, expect, it, vi } from 'vitest';
import { createDraftListNameCache, draftListName, firstMarkdownHeading } from './draft-list';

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


describe('document display-name cache', () => {
  it.each([
    [{ title: 'Explicit' }, 'Explicit'],
    [{ text: '# Changed' }, 'Changed'],
    [{ format: 'plain' }, 'Intro'],
  ] as const)('invalidates a changed naming input %j', (change, expected) => {
    const derive = vi.fn(draftListName);
    const cache = createDraftListNameCache(derive);
    const source = { id: 'one', title: 'Untitled document', text: 'Intro\n\n# Heading', format: 'markdown' };
    expect(cache.get(source)).toBe('Heading');
    expect(cache.get({ ...source, ...change })).toBe(expected);
    expect(derive).toHaveBeenCalledTimes(2);
  });
  it('reuses names across refreshes and invalidates each naming input', () => {
    const derive = vi.fn(draftListName);
    const cache = createDraftListNameCache(derive);
    const source = { id: 'one', title: 'Untitled document', text: 'First\n===', format: 'markdown' };
    expect(cache.get(source)).toBe('First');
    expect(cache.get({ ...source })).toBe('First');
    expect(derive).toHaveBeenCalledTimes(1);
    expect(cache.get({ ...source, text: 'Second\n---' })).toBe('Second');
    expect(cache.get({ ...source, title: 'Explicit' })).toBe('Explicit');
    expect(cache.get({ ...source, text: 'Intro\n\nHeading\n===', format: 'plain' })).toBe('Intro');
    expect(derive).toHaveBeenCalledTimes(4);
  });
  it('drops removed documents and releases all entries on clear', () => {
    const derive = vi.fn(draftListName);
    const cache = createDraftListNameCache(derive);
    const one = { id: 'one', title: 'Untitled document', text: '# One', format: 'markdown' };
    const two = { ...one, id: 'two', text: '# Two' };
    cache.get(one); cache.get(two);
    cache.retain(new Set(['two']));
    cache.get(two);
    expect(derive).toHaveBeenCalledTimes(2);
    cache.get(one);
    expect(derive).toHaveBeenCalledTimes(3);
    cache.clear();
    cache.get(one); cache.get(two);
    expect(derive).toHaveBeenCalledTimes(5);
  });
});
