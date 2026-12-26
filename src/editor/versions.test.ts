import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoredDraft } from './indexeddb';
import { createVersionKeeper, KEEP_EVERY_MS, keepHistory, NEWEST_KEPT, VERSIONS_MAX, VERSIONS_MAX_BYTES, versionsToDrop } from './versions';

const at = (day: number, hour: number, size = 100) => ({ savedAt: new Date(2026, 0, day, hour).getTime(), size });

describe('versionsToDrop (#37)', () => {
  it('keeps the newest 10 of a day and then only the last of each earlier day', () => {
    const today = Array.from({ length: 12 }, (_, i) => at(20, 22 - i));
    const earlier = [at(19, 18), at(19, 9), at(17, 23), at(17, 1), at(16, 5)];
    const drop = versionsToDrop([...today, ...earlier]);
    expect(drop).toEqual([today[10], today[11], earlier[1], earlier[3]]);
    expect(today.slice(0, NEWEST_KEPT).some(version => drop.includes(version))).toBe(false);
  });

  it('does not count a day twice when the newest 10 end inside it', () => {
    const versions = [...Array.from({ length: 9 }, (_, i) => at(20, 20 - i)), at(19, 20), at(19, 12), at(18, 12)];
    expect(versionsToDrop(versions)).toEqual([versions[10]]);
  });

  it('keeps at most 30, dropping the oldest days', () => {
    const versions = Array.from({ length: 40 }, (_, i) => ({ savedAt: new Date(2026, 5, 40 - i, 12).getTime(), size: 1 }));
    expect(versionsToDrop(versions)).toEqual(versions.slice(VERSIONS_MAX));
  });

  it('keeps about 5 MB, but always the newest', () => {
    const half = VERSIONS_MAX_BYTES / 2;
    const versions = [at(4, 1, half), at(3, 1, half), at(2, 1, 1), at(1, 1, 1)];
    expect(versionsToDrop(versions)).toEqual([versions[2], versions[3]]);
    expect(versionsToDrop([at(4, 1, VERSIONS_MAX_BYTES * 2), at(3, 1, 1)])).toHaveLength(1);
    expect(versionsToDrop([at(4, 1, VERSIONS_MAX_BYTES * 2)])).toEqual([]);
  });

  it('drops nothing twice: a thinned list stays as it is', () => {
    const versions = Array.from({ length: 60 }, (_, i) => ({ savedAt: new Date(2026, 5, 30, 12).getTime() - i * 5 * 3600_000, size: 10 }));
    const drop = new Set(versionsToDrop(versions));
    expect(versionsToDrop(versions.filter(version => !drop.has(version)))).toEqual([]);
  });
});

describe('createVersionKeeper (#37)', () => {
  const row = (patch: Partial<StoredDraft> = {}): StoredDraft => ({ id: 'doc', title: 'T', text: 'Старый текст', updatedAt: 1, revision: 3, ...patch });
  function keeper(allowed = () => true) {
    const transaction = vi.fn(() => { throw new DOMException('Closed', 'InvalidStateError'); });
    return { transaction, ...createVersionKeeper({ database: () => ({ transaction }) as unknown as IDBDatabase, allowed }) };
  }

  it('never rejects when storage fails, and does not try again at every save', async () => {
    const { afterSave, transaction } = keeper();
    await expect(afterSave('doc', row(), 1_000)).resolves.toBeUndefined();
    await afterSave('doc', row({ revision: 4 }), 1_300);
    expect(transaction).toHaveBeenCalledTimes(1);
    await afterSave('other', row({ id: 'other' }), 1_300);
    expect(transaction).toHaveBeenCalledTimes(2);
    await afterSave('doc', row({ revision: 5 }), 1_000 + KEEP_EVERY_MS);
    expect(transaction).toHaveBeenCalledTimes(3);
  });

  it('starts the first 30 minutes of a new document at its first save', async () => {
    const { afterSave, transaction } = keeper();
    await afterSave('doc', undefined, 1_000);
    await afterSave('doc', row({ revision: 1, text: 'П' }), 1_500);
    expect(transaction).not.toHaveBeenCalled();
    await afterSave('doc', row({ revision: 9 }), 1_000 + KEEP_EVERY_MS);
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('does not stop for long when the clock moves back', async () => {
    const { afterSave, transaction } = keeper();
    await afterSave('doc', row(), 10 * KEEP_EVERY_MS);
    await afterSave('doc', row({ revision: 4 }), KEEP_EVERY_MS);
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a private row', row({ private: true }), true],
    ['an empty row', row({ text: ' \n' }), true],
    ['a Private session or history turned off', row(), false],
  ])('does not open a transaction for %s', async (_, replaced, allowed) => {
    const { afterSave, transaction } = keeper(() => allowed);
    await afterSave('doc', replaced, 1_000);
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('keepHistory (#37)', () => {
  let value: string | null;
  beforeEach(() => { value = null; vi.stubGlobal('localStorage', { getItem: () => value }); });
  afterEach(() => { vi.unstubAllGlobals(); });
  it('is on by default and off when chosen or unreadable', () => {
    expect(keepHistory()).toBe(true);
    value = 'off';
    expect(keepHistory()).toBe(false);
    vi.stubGlobal('localStorage', { getItem: () => { throw new DOMException('Blocked', 'SecurityError'); } });
    expect(keepHistory()).toBe(false);
  });
});
