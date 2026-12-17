import { expect, it } from 'vitest';
import { readingView, suppliesPageHeading } from './view';
it('renders Markdown only when the link asks for rendered view', () => {
  expect(readingView({ format: 'markdown', view: 'rendered' })).toBe('rendered');
  expect(readingView({ format: 'markdown', view: 'source' })).toBe('source');
  expect(readingView({ format: 'plain', view: 'rendered' })).toBe('source');
  expect(readingView({ format: 'unknown', view: 'rendered' })).toBe('source');
});

it('uses a nonempty top-level H1 as the reader heading', () => {
  expect(suppliesPageHeading({ tagName: 'H1', textContent: 'Title' })).toBe(true);
  expect(suppliesPageHeading({ tagName: 'H1', textContent: '  ' })).toBe(false);
  expect(suppliesPageHeading({ tagName: 'H2', textContent: 'Section' })).toBe(false);
  expect(suppliesPageHeading(null)).toBe(false);
});
