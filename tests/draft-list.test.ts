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
} from '../src/editor/draft-list';

describe('draftTextPreview', () => {
  test('flattens whitespace and truncates with an ellipsis', () => {
    expect(draftTextPreview('')).toBe('');
    expect(draftTextPreview('Hello   world\nfrom the body')).toBe('Hello world from the body');
    const long = draftTextPreview('a'.repeat(60));
    expect(long.endsWith('…')).toBe(true);
    expect(long.length).toBe(48);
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
