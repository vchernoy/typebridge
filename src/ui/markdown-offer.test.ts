import { afterEach, describe, expect, it, vi } from 'vitest';
import { answeredOffers, MARKDOWN_OFFER_KEY, rememberAnsweredOffer } from './markdown-offer';

afterEach(() => vi.unstubAllGlobals());

function stubStorage(initial?: string): Map<string, string> {
  const values = new Map(initial === undefined ? [] : [[MARKDOWN_OFFER_KEY, initial]]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } });
  return values;
}

describe('answered Markdown offers (#764)', () => {
  it('keeps each document once and drops the oldest after 200', () => {
    stubStorage();
    for (let i = 0; i < 201; i++) rememberAnsweredOffer(`doc-${i}`);
    rememberAnsweredOffer('doc-5');
    const ids = answeredOffers();
    expect(ids).toHaveLength(200);
    expect(ids).not.toContain('doc-0');
    expect(ids.at(-1)).toBe('doc-5');
  });

  it('reads unusable or blocked storage as no answers', () => {
    for (const value of ['not json', '{}', 'null']) {
      stubStorage(value);
      expect(answeredOffers()).toEqual([]);
    }
    stubStorage('["a",1,null,"b"]');
    expect(answeredOffers()).toEqual(['a', 'b']);
    vi.stubGlobal('localStorage', undefined);
    expect(answeredOffers()).toEqual([]);
    expect(() => rememberAnsweredOffer('a')).not.toThrow();
  });
});
