import { describe, expect, it } from 'vitest';
import { draftListName, draftTextPreview } from '../src/editor/draft-list';

const named = (text: string): string => draftListName({ title: 'Untitled document', text, format: 'markdown' });

describe('a very long line in the Documents list (#625)', () => {
  it.each(['=', '-', '>', '> ', '* ', '<b>'])('names and previews a document that starts with millions of %j', mark => {
    const text = `${mark.repeat(3_000_000)}\nAfter the line`;
    expect(named(text)).toBe('After the line');
    expect(() => draftTextPreview(text, 48, 'markdown')).not.toThrow();
  });

  it('still reads how a long line ends', () => {
    const filler = 'x'.repeat(1_000_000);
    expect(named(`<img src="data:image/png;base64,${filler}">\nAfter the image`)).toBe('After the image');
    expect(named(`<!-- ${filler} -->\nAfter the comment`)).toBe('After the comment');
    expect(named(`$$ ${filler} $$\nAfter the formula`)).toBe('After the formula');
    expect(named(`> A long quote ${filler}`)).toMatch(/^A long quote x+…$/);
  });
});
