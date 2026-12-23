import { describe, expect, test } from 'vitest';
import {
  draftBadges,
  draftEditedLabel,
  draftListName,
  draftMatchesQuery,
  draftRowAccessibleName,
  draftTextPreview,
  firstMarkdownHeading,
  isPlaceholderTitle,
  typeaheadIndex,
} from '../src/editor/draft-list';

describe('draftTextPreview', () => {
  test('flattens whitespace and truncates with an ellipsis', () => {
    expect(draftTextPreview('')).toBe('');
    expect(draftTextPreview('Hello   world\nfrom the body')).toBe('Hello world from the body');
    const long = draftTextPreview('a'.repeat(60));
    expect(long.endsWith('…')).toBe(true);
    expect(long.length).toBe(48);
  });

  test('plain text keeps characters that are Markdown markers', () => {
    expect(draftTextPreview('# 1 *a* [b](c)')).toBe('# 1 *a* [b](c)');
    expect(draftTextPreview('# 1 *a* [b](c)', 48, 'plain')).toBe('# 1 *a* [b](c)');
  });
});

describe('Markdown preview without markers (#459)', () => {
  const preview = (text: string) => draftTextPreview(text, 120, 'markdown');

  test.each([
    ['# ActivePress: **rules** #\n\nSee [the *docs*](https://a.example/c_(d)).', 'ActivePress: rules See the docs.'],
    ['Title\n===\nBody\n\n---\n\nMore', 'Title Body More'],
    ['***all*** **bold *it*** *a **b** c* ~~old~~ __b__ _курсив_', 'all bold it a b c old b курсив'],
    ['*over two\nlines* and [a wrapped\nlink](https://a.example)', 'over two lines and a wrapped link'],
    ['snake_case_name, 2 * 3 * 4, #tag, 10:30 [note]', 'snake_case_name, 2 * 3 * 4, #tag, 10:30 [note]'],
    ['`a*b*` and \\*literal\\* and ``x`y``', 'a*b* and *literal* and x`y'],
    ['[![logo](logo.png)](https://a.example) <b>Name</b> <https://b.example>', 'logo Name https://b.example'],
    ['- [ ] task\n- item\n1. first\n> quoted', 'task item first quoted'],
    ['| Plan | Price |\n|---|:-:|\n| Basic | **10** |', 'Plan Price Basic 10'],
    ['---\ntitle: x\n---\n<!-- note -->\nText', 'Text'],
    ['```calc\na = 1\n```\n\n$$\nx^2\n$$\n\n:::tip[Note]\nTotal: **:value[a]{format=fixed:2}** or {{a}}\n:::', 'Total: … or …'],
    ['Write to: <me@example.com>, <https://a.example/_x_>, <tel:+1-555>', 'Write to: me@example.com, https://a.example/_x_, tel:+1-555'],
    ['<me@example.com>', 'me@example.com'],
    ['<https://a.example/_x_>', 'https://a.example/_x_'],
    ['<me@example.com> <tel:+1-555>\nMore', 'me@example.com tel:+1-555 More'],
    ['<div align="center">\n</div>\n<https://a.example>\nMore', 'https://a.example More'],
    ['a <b title="x@y">bold</b> 1 < 2 @ 3 > 2', 'a bold 1 < 2 @ 3 > 2'],
    ['[The *docs*][Guide], [guide][], [`calc`] ![logo][l]\n\n[guide]: <https://a.example> "Title"\n[`calc`]: b.html\n[l]: l.png', 'The docs, guide, calc logo'],
    ['a[i][j] and [note][x] [note]: two words', 'a[i][j] and [note][x] [note]: two words'],
    ['Text[^1] and [^2].\n\n[^1]: The footnote.', 'Text and [^2].'],
    ['Plan | Price\n:-- | --:\nBasic | **10**\n\nThis | that', 'Plan Price Basic 10 This | that'],
    ['> A | B\n> ---|---\n> `x\\|y` | 2', 'A B x|y 2'],
    ['|x| = 3', '|x| = 3'],
    [`![photo](data:image/png;base64,${'A'.repeat(50_000)})\nafter`, 'photo'],
  ])('reads %j', (text, shown) => {
    expect(preview(text)).toBe(shown);
  });

  test('a document with nothing but code still shows something', () => {
    expect(preview('```calc\na = 1\n```')).toBe('```calc a = 1 ```');
    expect(preview('  \n')).toBe('');
  });

  test('a long document is truncated like plain text, and only its start is read', () => {
    const start = 'word '.repeat(100);
    const shown = preview(start);
    expect(shown).toBe(draftTextPreview(start, 120));
    expect(shown.endsWith('…')).toBe(true);
    // Prose after a very long code block is not looked for.
    expect(preview('```\n' + 'code\n'.repeat(10_000) + '```\nafter')).toMatch(/^``` code code .*…$/);
  });

  test('search still matches the raw text', () => {
    const text = 'See [docs](https://a.example/guide)';
    expect(preview(text)).toBe('See docs');
    expect(draftMatchesQuery({ title: 'Notes', text, query: '](https://a.example/guide' })).toBe(true);
  });
});

describe('typeahead in the Documents list (#459)', () => {
  const names = ['Анна', 'Budget', 'аист', 'Арбуз', '2027  plan'];

  test('one letter moves to the next name that starts with it, ignoring case, and wraps', () => {
    expect(typeaheadIndex(names, 'а', 0)).toBe(2);
    expect(typeaheadIndex(names, 'А', 2)).toBe(3);
    expect(typeaheadIndex(names, 'а', 3)).toBe(0);
    expect(typeaheadIndex(names, 'b', 1)).toBe(1);
    expect(typeaheadIndex(names, '2', -1)).toBe(4);
  });

  test('more letters narrow from the current row and may keep it', () => {
    expect(typeaheadIndex(names, 'ан', 0)).toBe(0);
    expect(typeaheadIndex(names, 'ар', 0)).toBe(3);
    expect(typeaheadIndex(names, '2027 p', 0)).toBe(4);
  });

  test('a repeated letter steps through its names unless a name starts that way', () => {
    expect(typeaheadIndex(names, 'аа', 2)).toBe(3);
    expect(typeaheadIndex(names, 'ааа', 3)).toBe(0);
    expect(typeaheadIndex([...names, 'Аарон'], 'аа', 2)).toBe(5);
  });

  test('composed and decomposed letters match; nothing matches otherwise', () => {
    expect(typeaheadIndex(['План', 'И\u0306од'], 'й', 0)).toBe(1);
    expect(typeaheadIndex(names, 'x', 0)).toBe(-1);
    expect(typeaheadIndex(names, 'анх', 0)).toBe(-1);
    expect(typeaheadIndex([], 'a', -1)).toBe(-1);
  });
});

describe('draftEditedLabel (#459: one date style)', () => {
  const now = new Date(2026, 11, 6, 12, 0, 0).getTime();
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  test('relative times within a week', () => {
    expect(draftEditedLabel(now, now)).toBe('Just now');
    expect(draftEditedLabel(now - 59_000, now)).toBe('Just now');
    expect(draftEditedLabel(now - minute, now)).toBe('1 min ago');
    expect(draftEditedLabel(now - 5 * minute, now)).toBe('5 min ago');
    expect(draftEditedLabel(now - hour, now)).toBe('1 h ago');
    expect(draftEditedLabel(now - 14 * hour, now)).toBe('14 h ago');
    expect(draftEditedLabel(now - day, now)).toBe('1 day ago');
    expect(draftEditedLabel(now - 3 * day, now)).toBe('3 days ago');
    expect(draftEditedLabel(now - 6 * day, now)).toBe('6 days ago');
  });

  test('a short date after a week, with the year only for other years', () => {
    expect(draftEditedLabel(new Date(2026, 10, 9, 8).getTime(), now, 'en-US')).toBe('Nov 9');
    expect(draftEditedLabel(new Date(2025, 10, 9, 8).getTime(), now, 'en-US')).toBe('Nov 9, 2025');
  });

  test('future times count as now; unknown times are empty', () => {
    expect(draftEditedLabel(now + hour, now)).toBe('Just now');
    expect(draftEditedLabel(0, now)).toBe('');
    expect(draftEditedLabel(Number.NaN, now)).toBe('');
  });
});

describe('auto-name from the first heading (#459)', () => {
  test('placeholder titles', () => {
    expect(isPlaceholderTitle('Untitled document')).toBe(true);
    expect(isPlaceholderTitle(' Untitled document 12 ')).toBe(true);
    expect(isPlaceholderTitle('Untitled document 0')).toBe(false);
    expect(isPlaceholderTitle('Untitled document (recovered)')).toBe(false);
    expect(isPlaceholderTitle('Untitled documents')).toBe(false);
    expect(isPlaceholderTitle('Notes')).toBe(false);
  });

  test('first ATX heading, skipping fenced code and closing hashes', () => {
    expect(firstMarkdownHeading('intro\n\n## ActivePress: rules ##\n# Later')).toBe('ActivePress: rules');
    expect(firstMarkdownHeading('```\n# not a heading\n```\n# Real')).toBe('Real');
    expect(firstMarkdownHeading('~~~~\n# no\n~~~\n# still code\n~~~~\n### Yes')).toBe('Yes');
    expect(firstMarkdownHeading('#hashtag\n#\n    # indented code\n')).toBe('');
    expect(firstMarkdownHeading('   ###   Spaced   ')).toBe('Spaced');
  });

  test('markdown placeholder documents use their heading', () => {
    expect(draftListName({ title: 'Untitled document 2', text: 'Some text\n# ActivePress: plan', format: 'markdown' }))
      .toBe('ActivePress: plan');
    // Without a # heading, the first line of text, as for plain text.
    expect(draftListName({ title: 'Untitled document', text: 'No heading here', format: 'markdown' }))
      .toBe('No heading here');
    expect(draftListName({ title: 'Untitled document', text: '```\ncode\n```', format: 'markdown' }))
      .toBe('Untitled document');
  });

  test('plain placeholder documents use their first non-empty line', () => {
    expect(draftListName({ title: 'Untitled document 3', text: '\n\n  Привет, мир  \nsecond' })).toBe('Привет, мир');
    expect(draftListName({ title: 'Untitled document', text: '   \n' })).toBe('Untitled document');
    expect(draftListName({ title: '', text: '' })).toBe('Untitled document');
  });

  test('named documents keep their title; long names are capped', () => {
    expect(draftListName({ title: 'Notes', text: '# Heading', format: 'markdown' })).toBe('Notes');
    const name = draftListName({ title: 'Untitled document', text: `# ${'x'.repeat(100)}`, format: 'markdown' });
    expect(name).toHaveLength(60);
    expect(name.endsWith('…')).toBe(true);
  });
});

describe('row badges and accessible name', () => {
  test('badges replace inline text', () => {
    expect(draftBadges({ unsaved: false, openElsewhere: false, privateNotSaved: false })).toEqual([]);
    expect(draftBadges({ unsaved: true, openElsewhere: true, privateNotSaved: false }))
      .toEqual(['Unsaved', 'Open in another window']);
    expect(draftBadges({ unsaved: true, openElsewhere: false, privateNotSaved: true })).toEqual(['Private · Not saved']);
  });

  test('the accessible name carries title, badges, preview and time', () => {
    expect(draftRowAccessibleName({ name: 'Notes', badges: ['Unsaved'], preview: 'Hello world', edited: '2 min ago' }))
      .toBe('Notes, Unsaved, Hello world, edited 2 min ago');
    expect(draftRowAccessibleName({ name: 'Notes', badges: [], preview: '', edited: 'Just now' }))
      .toBe('Notes, edited just now');
  });
});

test('search matches the stored title, the shown name and the body', () => {
  expect(draftMatchesQuery({ title: 'Letter', text: 'privet', query: 'PRI' })).toBe(true);
  expect(draftMatchesQuery({ title: 'Letter', text: 'privet', query: 'xyz' })).toBe(false);
  expect(draftMatchesQuery({ title: 'Untitled document', name: 'Plan', text: '# Plan', query: 'untitled' })).toBe(true);
  expect(draftMatchesQuery({ title: 'Untitled document', name: 'Shopping', text: 'x', query: 'shop' })).toBe(true);
  expect(draftMatchesQuery({ title: 'A', text: 'b', query: '   ' })).toBe(true);
});
