import { beforeEach, expect, it, vi } from 'vitest';
import type { StorageClear } from '../editor/clear-data';
import { readHostLayout, type HostWindowLayout } from './layout';
import { createLayoutPersistence } from './layout-persistence';
import { createWindowArrangement } from './window-arrangement';

let clear: (detail: StorageClear) => void;
vi.mock('../editor/clear-data', () => ({ onStorageClear: (callback: typeof clear) => { clear = callback; } }));

const win = (id: string, documentId?: string): HostWindowLayout => ({ id, x: 0, y: 0, w: 400, h: 300, z: 1, documentId });
let reported: Record<string, string | undefined>;

function memory(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  } as unknown as Storage;
}
function harness() {
  const storage = memory();
  const arrangement = createWindowArrangement(() => ({ width: 1000, height: 700 }));
  arrangement.start([win('main', 'doc-1'), win('w2', 'doc-2')]);
  const persistence = createLayoutPersistence({ storage, arrangement, probeDocumentId: id => reported[id] });
  const savedIds = () => readHostLayout(storage)?.windows.map(w => w.documentId);
  return { persistence, savedIds };
}
beforeEach(() => { reported = {}; });

it('saves the document each editor reports, or the last known one when it cannot be asked', () => {
  const { persistence, savedIds } = harness();
  reported = { main: 'doc-9' };
  persistence.save();
  expect(savedIds()).toEqual(['doc-9', 'doc-2']);
  // Empty means the editor's document must not be persisted.
  reported = { main: '' };
  persistence.save();
  expect(savedIds()).toEqual([undefined, 'doc-2']);
});

it('does not save an erased document that a window still reports, until it shows another one', () => {
  const { persistence, savedIds } = harness();
  reported = { main: 'doc-1' };
  clear({ nonce: 'a', documentId: 'doc-1' });
  persistence.save();
  expect(savedIds()).toEqual([undefined, 'doc-2']);
  expect(persistence.acceptDocument('main', 'doc-1')).toBe(false);
  expect(persistence.acceptDocument('main', 'doc-3')).toBe(true);
  reported = { main: 'doc-3' };
  persistence.save();
  expect(savedIds()).toEqual(['doc-3', 'doc-2']);
});

it('saves nothing after everything was erased', () => {
  const { persistence, savedIds } = harness();
  persistence.save();
  clear({ nonce: 'b' });
  expect(persistence.stopped()).toBe(true);
  reported = { main: 'doc-9' };
  persistence.save();
  expect(savedIds()).toEqual(['doc-1', 'doc-2']);
});
