import { describe, expect, it } from 'vitest';
import { OPENED_SHORT_STORAGE, openedShortFor, rememberOpenedShort } from './short-link';

const memory = (): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
};
const URL_OK = 'https://typebridge.net/s/#AbCdEfGhIj.0123456789abcdefghijkl';

describe('the short link a tab opened', () => {
  it('is offered only for the same document, until it expires', () => {
    const storage = memory();
    rememberOpenedShort({ url: URL_OK, payload: '3.abc', expiresAt: 2_000 }, storage);
    expect(openedShortFor('3.abc', 1_000, storage)).toEqual({ url: URL_OK, payload: '3.abc', expiresAt: 2_000 });
    expect(openedShortFor('3.other', 1_000, storage)).toBeUndefined();
    expect(openedShortFor('3.abc', 2_000, storage)).toBeUndefined();
    expect(openedShortFor(undefined, 1_000, storage)).toBeUndefined();
  });

  it('keeps links that never expire', () => {
    const storage = memory();
    rememberOpenedShort({ url: URL_OK, payload: '3.abc', expiresAt: null }, storage);
    expect(openedShortFor('3.abc', Number.MAX_SAFE_INTEGER, storage)?.expiresAt).toBeNull();
  });

  it('ignores damaged or foreign records', () => {
    const storage = memory();
    for (const value of ['not json', '{"payload":"3.abc"}', JSON.stringify({ url: 'https://typebridge.net/read.html#doc=3.abc', payload: '3.abc', expiresAt: null }),
      JSON.stringify({ url: 'https://typebridge.net/s/#broken', payload: '3.abc', expiresAt: null }), JSON.stringify({ url: URL_OK, payload: '3.abc', expiresAt: 'soon' })]) {
      storage.data.set(OPENED_SHORT_STORAGE, value);
      expect(openedShortFor('3.abc', 1, storage)).toBeUndefined();
    }
  });
});
