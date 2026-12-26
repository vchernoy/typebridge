import { describe, expect, it } from 'vitest';
import { MOVE_FORMAT, MOVE_VERSION, parseMoveData } from './move-format';

const valid = (extra: Record<string, unknown> = {}) => ({ format: MOVE_FORMAT, version: MOVE_VERSION, documents: [], shared: [], settings: {}, ...extra });

describe('parseMoveData (#426)', () => {
  it('rejects anything that is not move data', () => {
    for (const value of [null, 'x', [], {}, { format: 'other' }]) expect(parseMoveData(value).ok).toBe(false);
    expect(parseMoveData(valid({ version: 2 }))).toEqual({ ok: false, reason: 'This move data was made by a newer TypeBridge.' });
    expect(parseMoveData(valid({ documents: 'x' })).ok).toBe(false);
    expect(parseMoveData(valid({ settings: [] })).ok).toBe(false);
  });

  it('rejects damaged or oversized documents', () => {
    expect(parseMoveData(valid({ documents: [null] })).ok).toBe(false);
    expect(parseMoveData(valid({ documents: [{ title: 1, text: '' }] })).ok).toBe(false);
    expect(parseMoveData(valid({ documents: [{ title: '', text: 'x'.repeat(20_000_001) }] })).ok).toBe(false);
    // Documents the editor accepts (an imported 5 MiB file) move.
    expect(parseMoveData(valid({ documents: [{ title: '', text: 'x'.repeat(5_000_000) }] })).ok).toBe(true);
  });

  it('normalizes documents and keeps only allow-listed string settings', () => {
    const parsed = parseMoveData(valid({
      documents: [
        { title: 'т'.repeat(200), text: 'Текст', format: 'weird', private: 'yes', updatedAt: -5, inputs: [['a', 1], ['b', false]] },
        { title: 'M', text: '# M', format: 'markdown', private: true, updatedAt: 42, inputs: [['a', 1]] },
        { title: 'I', text: 'x', inputs: [['a', 1], ['code', '001']] },
      ],
      shared: [{ payload: '3.abc', inputs: [['r', 2]] }, { payload: '2.def', inputs: 'no' }, { payload: '3.reset', inputs: [] }, '3.bare', { payload: 7 }, { payload: 'x'.repeat(60_000) }],
      settings: { 'typebridge.appearance.v1': 'dark', 'typebridge.autosave.v1': 1, 'evil.key': 'x' },
    }));
    if (!parsed.ok) throw new Error(parsed.reason);
    const [first, second, third] = parsed.data.documents;
    expect(first.title).toHaveLength(150);
    expect(first).toMatchObject({ text: 'Текст', format: 'plain', private: false });
    expect(first.updatedAt).toBeGreaterThan(0);
    expect(first.inputs).toBeUndefined(); // Malformed input values are dropped, not the document.
    expect(second).toEqual({ title: 'M', text: '# M', format: 'markdown', private: true, updatedAt: 42 }); // Private: never.
    expect(third.inputs).toEqual([['a', 1], ['code', '001']]);
    expect(parsed.data.shared).toEqual([{ payload: '3.abc', inputs: [['r', 2]] }, { payload: '2.def' }, { payload: '3.reset', inputs: [] }]);
    expect(parsed.data.settings).toEqual({ 'typebridge.appearance.v1': 'dark' });
  });

  // Written out rather than built from the constants: files already downloaded must stay readable (#449).
  it('reads a backup file from December 2026', () => {
    const file = '{"format":"typebridge-move","version":1,"documents":[{"title":"Старый","text":"Текст","format":"plain","private":false,"updatedAt":1796169600000,"inputs":[["price",42]]}],"shared":[{"payload":"3.abc"}],"settings":{"typebridge.appearance.v1":"dark"}}';
    expect(parseMoveData(JSON.parse(file))).toEqual({ ok: true, data: JSON.parse(file) });
  });
});
