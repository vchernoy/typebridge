import { describe, expect, it } from 'vitest';
import { sharePreview, shareValuesSummary } from './share-dialog';

describe('sharePreview', () => {
  it('shows short text whole, without trailing blank lines', () => {
    expect(sharePreview('Привет\nмир\n\n')).toBe('Привет\nмир');
    expect(sharePreview('')).toBe('');
  });
  it('cuts long text at a word boundary with an ellipsis', () => {
    const preview = sharePreview('слово '.repeat(100));
    expect(preview.endsWith('слово…')).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(281);
  });
});

describe('shareValuesSummary', () => {
  it('says which values the reader sees for each choice (#568)', () => {
    expect(shareValuesSummary(2, false, false)).toBe('Readers start with the author’s values, not your 2 current parameters.');
    expect(shareValuesSummary(1, false, true)).toBe('Readers start with your 1 current parameter.');
    expect(shareValuesSummary(2, true, true)).toBe('Readers start with your 2 current parameters and current quiz answers and results.');
    expect(shareValuesSummary(0, true, false)).toBe('Readers start with the author’s values and fresh quizzes, not your current quiz answers and results.');
    expect(shareValuesSummary(0, false, true)).toBe('This document has no current parameters to include.');
  });

  it('names older values of a started quiz only when they are included (#598)', () => {
    expect(shareValuesSummary(1, true, true, ['x = 2', 'y = 5'])).toBe('Readers start with your 1 current parameter and current quiz answers and results. Started quizzes keep their older x = 2, y = 5.');
    expect(shareValuesSummary(1, true, false, ['x = 2'])).not.toContain('x = 2');
  });
});
