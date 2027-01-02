import { expect, it } from 'vitest';
import { openedShortExpiry } from './share-opened-link';

it('says when the opened short link stops working, in the reader’s format', () => {
  expect(openedShortExpiry(null)).toBe('Never expires.');
  const noon = new Date(2026, 6, 15, 12, 30).getTime();
  expect(openedShortExpiry(noon, 'en-GB')).toMatch(/^Expires 15 Jul 2026,? .*12:30\.$/);
});
