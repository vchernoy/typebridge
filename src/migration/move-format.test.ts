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
    expect(parseMoveData(valid({ documents: [{ title: '', text: 'x'.repeat(2_000_001) }] })).ok).toBe(false);
  });

  it('normalizes documents and keeps only allow-listed string settings', () => {
    const parsed = parseMoveData(valid({
      documents: [{ title: 'т'.repeat(200), text: 'Текст', format: 'weird', private: 'yes', updatedAt: -5 }, { title: 'M', text: '# M', format: 'markdown', private: true, updatedAt: 42 }],
      shared: ['3.abc', 7, 'x'.repeat(60_000)],
      settings: { 'typebridge.appearance.v1': 'dark', 'typebridge.autosave.v1': 1, 'evil.key': 'x' },
    }));
    if (!parsed.ok) throw new Error(parsed.reason);
    const [first, second] = parsed.data.documents;
    expect(first.title).toHaveLength(150);
    expect(first).toMatchObject({ text: 'Текст', format: 'plain', private: false });
    expect(first.updatedAt).toBeGreaterThan(0);
    expect(second).toEqual({ title: 'M', text: '# M', format: 'markdown', private: true, updatedAt: 42 });
    expect(parsed.data.shared).toEqual(['3.abc']);
    expect(parsed.data.settings).toEqual({ 'typebridge.appearance.v1': 'dark' });
  });
});
