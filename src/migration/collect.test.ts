import { afterEach, expect, it, vi } from 'vitest';
import { MOVE_FORMAT, MOVE_VERSION, MOVED_SETTINGS } from './move-format';

function storage(values: Record<string, string> = {}) {
  const keys = Object.keys(values);
  return {
    length: keys.length,
    key: (index: number) => keys[index] ?? null,
    getItem: (key: string) => values[key] ?? null,
    setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn(),
  };
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it('imports without page startup and reads settings when IndexedDB is unavailable', async () => {
  const local = storage({ [MOVED_SETTINGS[0]]: 'dark', 'another-app': 'keep' });
  const session = storage();
  const navigate = vi.fn();
  const upload = vi.fn();
  vi.stubGlobal('window', undefined);
  vi.stubGlobal('document', undefined);
  vi.stubGlobal('location', { replace: navigate });
  vi.stubGlobal('indexedDB', undefined);
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('sessionStorage', session);
  vi.stubGlobal('fetch', upload);
  const { collectMoveData } = await import('./collect');
  expect(await collectMoveData()).toEqual({
    data: { format: MOVE_FORMAT, version: MOVE_VERSION, documents: [], shared: [], settings: { [MOVED_SETTINGS[0]]: 'dark' } },
    unreadable: false,
  });
  expect(navigate).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  for (const store of [local, session]) {
    expect(store.setItem).not.toHaveBeenCalled();
    expect(store.removeItem).not.toHaveBeenCalled();
    expect(store.clear).not.toHaveBeenCalled();
  }
});
