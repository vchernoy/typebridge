import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearContentMetadata, clearDocumentMetadata, parseStorageClear, deleteContentDatabase } from './clear-data';
import { LAYOUT_EPOCH_KEY } from '../host/layout-storage';
import { SHARED_REMOVAL_KEY } from './shared-invalidation';
afterEach(() => vi.unstubAllGlobals());
function storage(data: Record<string, string>, failingKey?: string): Storage {
  const value = { ...data };
  Object.defineProperties(value, {
    getItem: { value: (key: string) => value[key] ?? null },
    setItem: { value: (key: string, raw: string) => { if (key === failingKey) throw new Error('Write denied'); value[key] = raw; } },
    removeItem: { value: (key: string) => { if (key === failingKey) throw new Error('Removal denied'); delete value[key]; } },
  });
  return value as unknown as Storage;
}
describe('content erasure', () => {
  it('removes all content metadata while retaining settings, the private switch and unrelated data', () => {
    const data = storage({ 'typebridge.autosave.v1': 'off', 'typebridge.find.matchCase.v1': 'on', 'typebridge.find.regex.v1': 'on',
      'typebridge.rules.v1': 'rules', unrelated: 'keep', 'typebridge.host.windows.v1': 'layout',
      'typebridge.recovery.v1.tab': 'secret', 'typebridge.pendingDraft.v1::w:main': 'secret', 'typebridge.activeDraft.v1::w:main': 'id',
      'typebridge.writingPosition.v1.w:main.id': 'position', 'typebridge.find.query.v1': 'query', 'typebridge.find.replace.v1::w:main': 'replacement',
      'typebridge.drafts.v1': 'old content', 'typebridge.accountLinks.v1': 'ids', 'typebridge.accountSeen.v1': 'ids' });
    clearContentMetadata(data);
    expect(Object.keys(data).sort()).toEqual(['typebridge.autosave.v1', 'typebridge.find.matchCase.v1', 'typebridge.find.regex.v1', 'typebridge.rules.v1', 'unrelated'].sort());
  });
  it('document clearing removes all window backups/hints/positions and only that layout identity', () => {
    const data = storage({ 'typebridge.pendingDraft.v1': JSON.stringify({ id: 'a', text: 'secret' }),
      'typebridge.pendingDraft.v1::w:other': JSON.stringify({ id: 'b', text: 'keep' }),
      'typebridge.recovery.v1.owner': JSON.stringify({ documentId: 'a' }),
      'typebridge.activeDraft.v1': 'a', 'typebridge.activeDraft.v1::w:other': 'b',
      'typebridge.writingPosition.v1.view:a': '{}', 'typebridge.writingPosition.v1.b': '{}',
      'typebridge.host.windows.v1': JSON.stringify({ windows: [{ id: 'main', documentId: 'a', x: 20 }, { id: 'w2', documentId: 'b' }] }) });
    clearDocumentMetadata(data, 'a');
    expect(data.getItem('typebridge.pendingDraft.v1')).toBeNull(); expect(data.getItem('typebridge.recovery.v1.owner')).toBeNull();
    expect(data.getItem('typebridge.activeDraft.v1')).toBeNull(); expect(data.getItem('typebridge.writingPosition.v1.view:a')).toBeNull();
    expect(data.getItem('typebridge.activeDraft.v1::w:other')).toBe('b');
    expect(JSON.parse(data.getItem('typebridge.host.windows.v1')!)).toEqual({ windows: [{ id: 'main', x: 20 }, { id: 'w2', documentId: 'b' }] });
  });
  it('accepts metadata-only notifications and rejects malformed ones', () => {
    expect(parseStorageClear({ nonce: 'n', documentId: 'a', text: 'discard' })).toEqual({ nonce: 'n', documentId: 'a' });
    expect(parseStorageClear({ nonce: 'n' })).toEqual({ nonce: 'n' });
    expect(parseStorageClear({ nonce: 'n', failed: true })).toEqual({ nonce: 'n', failed: true });
    expect(parseStorageClear({ nonce: 'n', failed: 'yes' })).toBeUndefined();
    expect(parseStorageClear({ nonce: '' })).toBeUndefined(); expect(parseStorageClear({ nonce: 'n', documentId: 4 })).toBeUndefined();
  });
});

it('keeps short links deletable but erases their addresses and titles, and the link a tab opened (#568)', () => {
  const link = (id: string, documentId: string) => ({ id, deleteToken: 'token', expiresAt: null, createdAt: 1, noPreview: true, url: 'https://typebridge.net/s/#' + id + '.key', title: 'secret ' + documentId, documentId });
  const key = 'typebridge.shortLinks.v1';
  const data = storage({ [key]: JSON.stringify([link('AAAAAAAAAA', 'a'), link('BBBBBBBBBB', 'b')]), 'typebridge.openedShortLink.v1': 'secret' });
  clearDocumentMetadata(data, 'a');
  expect(data.getItem(key)).not.toContain('secret a'); expect(data.getItem(key)).toContain('secret b');
  clearContentMetadata(data);
  expect(JSON.parse(data.getItem(key)!)).toEqual(['AAAAAAAAAA', 'BBBBBBBBBB'].map(id => ({ id, deleteToken: 'token', expiresAt: null, createdAt: 1, noPreview: true })));
  expect(data.getItem('typebridge.openedShortLink.v1')).toBeNull();
});

it('erases a document’s backups even when its short links cannot be rewritten (#568)', () => {
  const key = 'typebridge.shortLinks.v1';
  const data = storage({ 'typebridge.pendingDraft.v1': JSON.stringify({ id: 'a', text: 'secret' }), 'typebridge.recovery.v1.owner': JSON.stringify({ documentId: 'a' }),
    [key]: JSON.stringify([{ id: 'AAAAAAAAAA', deleteToken: 'token', expiresAt: null, createdAt: 1, noPreview: true, url: 'link', title: 'title', documentId: 'a' }]) }, key);
  expect(() => clearDocumentMetadata(data, 'a')).toThrow('Write denied');
  expect(data.getItem('typebridge.pendingDraft.v1')).toBeNull(); expect(data.getItem('typebridge.recovery.v1.owner')).toBeNull();
});

it('database deletion waits through blocking and resolves only after actual deletion succeeds', async () => {
  const data = storage({}); vi.stubGlobal('localStorage', data);
  const request = {} as IDBOpenDBRequest;
  const remove = vi.fn(() => { expect(data.getItem(SHARED_REMOVAL_KEY)).toBeTruthy(); return request; });
  vi.stubGlobal('indexedDB', { deleteDatabase: remove });
  const blocked = vi.fn(); let done = false;
  const promise = deleteContentDatabase(blocked).then(() => { done = true; });
  request.onblocked!(new Event('blocked') as IDBVersionChangeEvent);
  await Promise.resolve(); expect(done).toBe(false); expect(blocked).toHaveBeenCalledOnce();
  request.onsuccess!(new Event('success')); await promise;
  expect(done).toBe(true); expect(remove).toHaveBeenCalledWith('typebridge');
});
it('database deletion failures reject rather than claiming erasure', async () => {
  vi.stubGlobal('localStorage', storage({}));
  const request = { error: new Error('blocked') } as unknown as IDBOpenDBRequest;
  vi.stubGlobal('indexedDB', { deleteDatabase: () => request });
  const promise = deleteContentDatabase(() => {});
  request.onerror!(new Event('error'));
  await expect(promise).rejects.toThrow('blocked');
});

it('does not delete the database if durable remember cancellation cannot be published', async () => {
  vi.stubGlobal('localStorage', { setItem: () => { throw new Error('Marker denied'); } });
  const remove = vi.fn(); vi.stubGlobal('indexedDB', { deleteDatabase: remove });
  await expect(deleteContentDatabase(() => {})).rejects.toThrow('Marker denied');
  expect(remove).not.toHaveBeenCalled();
});

it('retains the cancellation marker through content cleanup', () => {
  const data = storage({ [SHARED_REMOVAL_KEY]: 'before-erasure', 'typebridge.pendingDraft.v1': 'content' });
  clearContentMetadata(data);
  expect(data.getItem(SHARED_REMOVAL_KEY)).toBe('before-erasure');
  expect(data.getItem('typebridge.pendingDraft.v1')).toBeNull();
});

it.each(['typebridge.pendingDraft.v1', 'typebridge.recovery.v1.owner'])('propagates removal failure for matching backup %s', key => {
  const raw = JSON.stringify({ id: 'a', documentId: 'a', text: 'retained backup' });
  const data = storage({ [key]: raw }, key);
  expect(() => clearDocumentMetadata(data, 'a')).toThrow('Removal denied');
  expect(data.getItem(key)).toBe(raw);
});

it('refuses database deletion when layout generation cannot advance', async () => {
  const data = storage({}); const set = data.setItem.bind(data);
  vi.stubGlobal('localStorage', { ...data, setItem: (key: string, value: string) => { if (key === LAYOUT_EPOCH_KEY) throw new Error('Epoch denied'); set(key, value); } });
  const remove = vi.fn(); vi.stubGlobal('indexedDB', { deleteDatabase: remove });
  await expect(deleteContentDatabase(() => {})).rejects.toThrow('Epoch denied');
  expect(remove).not.toHaveBeenCalled();
});

it('clears document IDs in epoch layouts and removes every layout slot on global clear', () => {
  const key = 'typebridge.host.windows.v1.epoch';
  const data = storage({ [key]: JSON.stringify({ windows: [{ id: 'main', documentId: 'a' }, { id: 'w2', documentId: 'b' }] }), [LAYOUT_EPOCH_KEY]: 'epoch' });
  clearDocumentMetadata(data, 'a');
  expect(JSON.parse(data.getItem(key)!)).toEqual({ windows: [{ id: 'main' }, { id: 'w2', documentId: 'b' }] });
  clearContentMetadata(data);
  expect(data.getItem(key)).toBeNull(); expect(data.getItem(LAYOUT_EPOCH_KEY)).toBe('epoch');
});

it('forgets the Markdown offers and the welcome’s blank document with all local data (#764)', () => {
  const data = storage({ 'typebridge.markdownOffer.v1': '["a"]', 'typebridge.welcomeBlank.v1': '1', 'typebridge.welcomeSeen.v1': '1' });
  clearContentMetadata(data);
  expect(Object.keys(data)).toEqual(['typebridge.welcomeSeen.v1']);
});
