import { expect, test, type Page } from '@playwright/test';
import { addFixtureScript } from './csp-fixture';
import { build } from 'vite';
import { resolve } from 'node:path';
import type * as Store from './fixtures/version-store';
import { putVersions, readStoredDocs, readVersions } from './storage-helpers';
import { currentDocumentId, documentAction, openSettings, setAutosave, setPrivateSession } from './settings-helpers';

// Older texts of saved documents (#37): the row a save replaces is kept, at most once per 30 minutes.
const HALF_HOUR = 30 * 60 * 1000;

async function ready(page: Page): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('data-role', 'editor');
  await expect(page.locator('#editor')).toBeEnabled();
}
async function save(page: Page, text: string): Promise<string> {
  await page.locator('#editor').fill(text);
  await expect.poll(async () => (await readStoredDocs(page)).map(row => row.text)).toContain(text);
  return currentDocumentId(page);
}
/** A saved document with one version: its text at the end of the previous session. */
async function withVersion(page: Page, old = 'Вчерашний текст', now = 'Сегодняшний текст'): Promise<string> {
  await page.goto('/editor.html'); await ready(page);
  await save(page, old);
  await page.reload(); await ready(page);
  await expect(page.locator('#editor')).toHaveValue(old);
  const id = await save(page, now);
  await expect.poll(async () => (await readVersions(page)).map(version => version.text)).toEqual([old]);
  return id;
}

test('a new session keeps the text as it was left, then nothing for 30 minutes', async ({ page }) => {
  await page.goto('/editor.html'); await ready(page);
  const id = await save(page, 'Первая сессия');
  await save(page, 'Первая сессия, конец');
  // The first saves of a new document are not worth a version.
  expect(await readVersions(page)).toEqual([]);
  const before = (await readStoredDocs(page, true))[0]!;
  await page.reload(); await ready(page);
  await save(page, 'Вторая сессия');
  await expect.poll(async () => (await readVersions(page)).length).toBe(1);
  const [version] = await readVersions(page);
  expect(version).toMatchObject({ documentId: id, revision: before.revision, savedAt: before.updatedAt, title: before.title, text: 'Первая сессия, конец' });
  expect(Object.keys(version!).sort()).toEqual(['documentId', 'format', 'keptAt', 'revision', 'savedAt', 'size', 'text', 'title']);
  await save(page, 'Вторая сессия, ещё');
  await page.reload(); await ready(page);
  await save(page, 'Третья сессия через минуту');
  await save(page, 'Третья сессия через минуту, ещё');
  expect(await readVersions(page)).toEqual([version]);

  // Half an hour later the next replaced text is kept too.
  await putVersions(page, [{ ...version!, keptAt: version!.keptAt - HALF_HOUR }]);
  await page.reload(); await ready(page);
  await save(page, 'После получаса');
  await expect.poll(async () => (await readVersions(page)).map(row => row.text)).toEqual(['Первая сессия, конец', 'Третья сессия через минуту, ещё']);
  expect(await readStoredDocs(page)).toMatchObject([{ id, text: 'После получаса' }]);
});

test('a version write that fails leaves the save, the text and Undo as they are', async ({ page }) => {
  await page.goto('/editor.html'); await ready(page);
  await save(page, 'Было');
  await page.reload(); await ready(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    (window as unknown as { failed: number }).failed = 0;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (this.name === 'versions') { (window as unknown as { failed: number }).failed++; throw new DOMException('Full', 'QuotaExceededError'); }
      return put.apply(this, args);
    };
  });
  await save(page, 'Стало');
  await expect.poll(() => page.evaluate(() => (window as unknown as { failed: number }).failed)).toBe(1);
  await expect(page.locator('#status-line')).toHaveText('Saved locally');
  await save(page, 'Стало ещё');
  await expect(page.locator('#status-line')).toHaveText('Saved locally');
  // Not tried again at every save.
  expect(await page.evaluate(() => (window as unknown as { failed: number }).failed)).toBe(1);
  expect(await readVersions(page)).toEqual([]);
  await page.locator('#undo').click();
  await expect(page.locator('#editor')).not.toHaveValue('Стало ещё');
});

test('versions are thinned when one is added', async ({ page }) => {
  const id = await withVersion(page);
  const [version] = await readVersions(page);
  const revision = version!.revision;
  // One version from each of 40 earlier days, and one of another document.
  await putVersions(page, [...Array.from({ length: 40 }, (_, day) => ({
    ...version!, revision: revision + 1 + day, text: `День ${day}`, savedAt: version!.savedAt - (40 - day) * 24 * 60 * 60 * 1000, keptAt: 0,
  })), { ...version!, documentId: 'other', keptAt: 0 }]);
  // The next version must be the newest revision: move the document ahead of the seeded ones.
  await page.evaluate(({ id, revision }) => new Promise<void>(resolve => {
    const open = indexedDB.open('typebridge');
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('documents', 'readwrite'), store = tx.objectStore('documents'), get = store.get(id);
      get.onsuccess = () => { store.put({ ...get.result, revision }); };
      tx.oncomplete = () => { db.close(); resolve(); };
    };
  }), { id, revision: revision + 200 });
  await page.reload(); await ready(page);
  await save(page, 'Новый текст');
  await expect.poll(async () => (await readVersions(page)).filter(row => row.documentId === id).length).toBe(30);
  const rows = await readVersions(page);
  expect(rows.filter(row => row.documentId === id).at(-1)!.text).toBe('Сегодняшний текст');
  expect(rows.filter(row => row.documentId === 'other')).toHaveLength(1);
});

for (const way of ['Delete…', 'Delete saved copy', 'Clear saved data…'] as const) test(`${way} deletes the document’s versions, and only its own`, async ({ page }) => {
  await withVersion(page);
  await putVersions(page, [{ documentId: 'other', revision: 1, savedAt: 1, keptAt: 1, size: 2, title: '', text: 'x' }]);
  if (way === 'Delete…') {
    await documentAction(page, '#delete-draft');
    await page.getByRole('dialog', { name: 'Delete document?' }).getByRole('button', { name: 'Delete document' }).click();
  } else if (way === 'Delete saved copy') await setAutosave(page, false, 'delete');
  else {
    await documentAction(page, '#clear-document-data');
    const dialog = page.getByRole('dialog', { name: 'Clear this document’s saved data?' });
    await expect(dialog).toContainText('older versions');
    await dialog.getByRole('button', { name: 'Clear saved data', exact: true }).click();
  }
  await expect.poll(async () => await readStoredDocs(page)).toEqual([]);
  expect((await readVersions(page)).map(version => version.documentId)).toEqual(['other']);
});

test('Clear local data deletes all versions', async ({ page }) => {
  await withVersion(page);
  await openSettings(page);
  await page.locator('#clear-local-data').click();
  const dialog = page.getByRole('dialog', { name: 'Clear local data?' });
  await expect(dialog).toContainText('older versions');
  await Promise.all([page.waitForEvent('load'), dialog.getByRole('button', { name: 'Clear local data', exact: true }).click()]);
  await ready(page);
  expect(await readVersions(page)).toEqual([]);
});

test('a document that becomes private loses its versions and gets no new ones', async ({ page }) => {
  await withVersion(page);
  await setAutosave(page, false, 'keep');
  expect(await readVersions(page)).toEqual([]);
  expect(await readStoredDocs(page)).toHaveLength(1);
  await page.locator('#editor').fill('Приватный текст');
  await setAutosave(page, true);
  await expect.poll(async () => (await readStoredDocs(page))[0]!.text).toBe('Приватный текст');
  // The row saved here replaced a private one.
  expect(await readVersions(page)).toEqual([]);
});

test('a Private session adds no version and keeps the existing ones', async ({ page }) => {
  await withVersion(page);
  const [version] = await readVersions(page);
  const old = { ...version!, keptAt: 0 };
  await putVersions(page, [old]);
  await page.reload(); await ready(page);
  // Typed but not saved yet: turning the session on makes one last save.
  await page.evaluate(() => { (window as unknown as { __typebridgeDelayPersistMs: number }).__typebridgeDelayPersistMs = 1_000; });
  await page.locator('#editor').fill('Последнее сохранение');
  await setPrivateSession(page, true);
  await expect.poll(async () => (await readStoredDocs(page))[0]!.text).toBe('Последнее сохранение');
  await page.locator('#editor').fill('Приватно');
  expect(await readVersions(page)).toEqual([old]);
});

for (const path of ['/editor.html', '/'] as const) test(`Keep document history can be turned off and offers to delete what is there (${path})`, async ({ page }) => {
  await withVersion(page);
  await page.goto(path);
  if (path === '/editor.html') await ready(page);
  await openSettings(page);
  const box = page.getByRole('checkbox', { name: 'Keep document history' });
  await expect(box).toBeChecked();
  await box.uncheck();
  const dialog = page.getByRole('dialog', { name: 'Delete existing history?' });
  await dialog.getByRole('button', { name: 'Keep existing history' }).click();
  await expect(box).toBeFocused();
  await expect(page.getByText('Existing versions were kept.', { exact: false })).toBeVisible();
  expect(await readVersions(page)).toHaveLength(1);
  await box.check();
  await box.uncheck();
  await dialog.getByRole('button', { name: 'Delete history' }).click();
  await expect(page.getByText('Document history is off and existing versions were deleted.')).toBeVisible();
  expect(await readVersions(page)).toEqual([]);
  const [row] = await readStoredDocs(page);
  expect(row!.text).toBe('Сегодняшний текст');

  // Off survives a reload, keeps nothing, and has nothing left to ask about.
  await page.goto('/editor.html'); await ready(page);
  await save(page, 'Без истории');
  expect(await readVersions(page)).toEqual([]);
  await openSettings(page);
  await expect(box).not.toBeChecked();
  await box.check(); await box.uncheck();
  await expect(page.getByText('Document history is off.', { exact: true })).toBeVisible();
  await expect(dialog).toBeHidden();
});

test('upgrading a version 7 database keeps every record and adds the versions store', async ({ page }) => {
  await page.goto('/icon-192.png');
  const row = { id: 'old', title: 'Старый', text: 'Текст v7', updatedAt: 1, revision: 3, upTo: 2, inputEpoch: 'e' };
  await page.evaluate(row => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('typebridge', 7);
    open.onupgradeneeded = () => {
      const db = open.result;
      db.createObjectStore('documents', { keyPath: 'id' }).put(row);
      db.createObjectStore('editOwnership', { keyPath: 'documentId' }).put({ documentId: 'other', ownerInstanceId: '', fence: 7, updatedAt: 1 });
      db.createObjectStore('changes', { keyPath: ['documentId', 'seq'] }).put({ documentId: 'other', seq: 1, run: 'r', field: 'text', value: 'b', previous: 'a' });
      db.createObjectStore('sharedItems', { keyPath: 'id' }).createIndex('digest', 'digest');
      db.createObjectStore('readerStates', { keyPath: 'id' }).put({ id: 'editable:other', version: 1, revision: 1, inputs: [['x', 2]] });
    };
    open.onsuccess = () => { open.result.close(); resolve(); };
    open.onerror = () => reject(open.error);
  }), row);
  await page.goto('/editor.html'); await ready(page);
  await expect(page.locator('#editor')).toHaveValue('Текст v7');
  const stored = await page.evaluate(() => new Promise<Record<string, unknown[]>>(resolve => {
    const open = indexedDB.open('typebridge');
    open.onsuccess = () => {
      const db = open.result, names = [...db.objectStoreNames], tx = db.transaction(names);
      const all = names.map(name => tx.objectStore(name).getAll());
      tx.oncomplete = () => { db.close(); resolve(Object.fromEntries(names.map((name, i) => [name, all[i]!.result]))); };
    };
  }));
  expect(stored.documents).toEqual([row]);
  expect(stored.changes).toHaveLength(1);
  expect(stored.readerStates).toHaveLength(1);
  expect(stored.editOwnership).toContainEqual({ documentId: 'other', ownerInstanceId: '', fence: 7, updatedAt: 1 });
  expect(stored.versions).toEqual([]);
  // The text from before the upgrade is the first version.
  await save(page, 'Текст v8');
  await expect.poll(async () => (await readVersions(page)).map(version => version.text)).toEqual(['Текст v7']);
});

let bundle: string | undefined;
async function versionStore(): Promise<string> {
  if (bundle) return bundle;
  const built = await build({ configFile: false, build: { write: false, lib: { entry: resolve('e2e/fixtures/version-store.ts'), name: 'VersionStore', formats: ['iife'] }, rolldownOptions: { output: { codeSplitting: false } } } });
  const output = (Array.isArray(built) ? built : [built]).flatMap(item => 'output' in item ? item.output : []).find(item => item.type === 'chunk');
  if (!output || output.type !== 'chunk') throw new Error('Missing fixture');
  return bundle = output.code;
}

test('a late version write keeps nothing for a document that changed in between', async ({ page }) => {
  await page.goto('/icon-192.png');
  await addFixtureScript(page, await versionStore());
  const result = await page.evaluate(async () => {
    const api = (window as unknown as { VersionStore: typeof Store }).VersionStore;
    const db = await api.openDraftDatabase();
    const now = 10 * api.KEEP_EVERY_MS;
    const kept: Record<string, unknown> = {};
    for (const change of ['none', 'deleted', 'created again', 'private', 'private and back', 'not allowed', 'same text'] as const) {
      const id = change, base = { id, title: 'Т', text: 'Было', updatedAt: 5 };
      const owner = { instanceId: 'w', fence: await api.claimEditOwnership(db, id, 'w', 1) };
      await api.commitOrCreateConflictCopy(db, base, 0, 'copy', owner);
      const { replaced } = await api.commitOrCreateConflictCopy(db, { ...base, text: 'Стало' }, 1, 'copy', owner);
      if (change === 'deleted' || change === 'created again') await api.deleteStoredDraft(db, id, 2, owner);
      if (change === 'created again') for (const revision of [0, 1, 2]) await api.commitDraft(db, base, revision);
      if (change.startsWith('private')) await api.updateDocumentPrivateFlag(db, id, true, 2, owner);
      if (change === 'private and back') await api.updateDocumentPrivateFlag(db, id, false, 2, owner);
      if (change === 'same text') await api.keepVersion(db, replaced!, 1, () => true);
      const start = await api.keepVersion(db, replaced!, now, () => change !== 'not allowed');
      const rows = await new Promise<unknown[]>(resolve => { const get = db.transaction('versions').objectStore('versions').getAll(api.versionsOf(id)); get.onsuccess = () => resolve(get.result); });
      kept[change] = [start ?? null, rows.length];
    }
    db.close();
    return { kept, now };
  });
  expect(result.kept).toEqual({
    none: [result.now, 1], deleted: [null, 0], 'created again': [null, 0], private: [null, 0], 'private and back': [null, 0], 'not allowed': [null, 0], 'same text': [result.now, 1],
  });
});


for (const mode of ['one quota error', 'persistent quota error'] as const) test(`document save recovers from ${mode} at most once (#663)`, async ({ page }) => {
  const id = await withVersion(page);
  const [version] = await readVersions(page);
  await putVersions(page, [
    { ...version!, revision: 0, text: 'Oldest' },
    { ...version!, documentId: 'other', text: 'Other document' },
  ]);
  await page.evaluate(mode => {
    const put = IDBObjectStore.prototype.put;
    const state = window as unknown as { saveAttempts: number };
    state.saveAttempts = 0;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (this.name === 'documents') {
        state.saveAttempts++;
        if (mode === 'persistent quota error' || state.saveAttempts === 1) throw new DOMException('Full', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
  }, mode);
  const text = 'Edited despite storage pressure';
  await page.locator('#editor').fill(text);
  await expect.poll(() => page.evaluate(() => (window as unknown as { saveAttempts: number }).saveAttempts)).toBe(2);
  if (mode === 'one quota error') {
    await expect.poll(async () => (await readStoredDocs(page)).find(row => row.id === id)?.text).toBe(text);
    await expect(page.locator('#status-line')).toHaveText('Saved locally');
  } else {
    await expect(page.locator('#editor')).toHaveValue(text);
    expect((await readStoredDocs(page)).find(row => row.id === id)?.text).toBe('Сегодняшний текст');
    await expect(page.locator('#status-line')).toContainText('Save failed — your text is unsaved. Copy or export it');
  }
  expect((await readVersions(page)).map(row => row.text).sort()).toEqual(['Other document', version!.text].sort());
});

test('quota cleanup respects revision, ownership, privacy and newest-version fences (#663)', async ({ page }) => {
  await page.goto('/icon-192.png');
  await addFixtureScript(page, await versionStore());
  const results = await page.evaluate(async () => {
    const api = (window as unknown as { VersionStore: typeof Store }).VersionStore;
    const db = await api.openDraftDatabase();
    const originalPut = IDBObjectStore.prototype.put;
    const originalDelete = IDBObjectStore.prototype.delete;
    const done = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
    });
    const results: Record<string, { attempts: number; error: string; versions: number[]; text: string }> = {};
    for (const mode of ['once', 'asynchronous quota', 'persistent', 'not quota', 'only newest', 'no history', 'missing owner', 'owner changed', 'revision changed', 'epoch changed', 'private', 'cleanup failed', 'owner changed before retry'] as const) {
      const id = mode;
      const owner = { instanceId: 'w', fence: await api.claimEditOwnership(db, id, 'w', 1) };
      const base = { id, title: 'Synthetic', text: 'Original', revision: 4, updatedAt: 1, inputEpoch: 'epoch' };
      const tx = db.transaction(['documents', 'versions'], 'readwrite');
      tx.objectStore('documents').put(base);
      if (mode !== 'no history') for (const revision of mode === 'only newest' ? [3] : [1, 2, 3]) {
        tx.objectStore('versions').put({ documentId: id, revision, savedAt: revision, keptAt: 1, size: 2, title: 'Synthetic', text: 'x' });
      }
      await done(tx);
      let attempts = 0, error = '';
      // Queue a competing write before the cleanup/retry transaction, without sleeps or timing assumptions.
      const change = (store: string, row: object) => {
        const tx = db.transaction(store, 'readwrite');
        originalPut.call(tx.objectStore(store), row);
      };
      IDBObjectStore.prototype.put = function (...args: Parameters<typeof originalPut>) {
        if (this.name !== 'documents') return originalPut.apply(this, args);
        attempts++;
        if (attempts > 1 && mode !== 'persistent') return originalPut.apply(this, args);
        if (mode === 'owner changed') change('editOwnership', { documentId: id, ownerInstanceId: 'other', fence: owner.fence + 1, updatedAt: 2 });
        if (mode === 'revision changed') change('documents', { ...base, revision: 5, text: 'Other edit' });
        if (mode === 'epoch changed') change('documents', { ...base, inputEpoch: 'different' });
        if (mode === 'private') change('documents', { ...base, private: true });
        if (mode === 'asynchronous quota') {
          // A real failing request aborts the first transaction. Present its request error as quota.
          const req = this.add(base);
          Object.defineProperty(req, 'error', { get: () => new DOMException('Full', 'QuotaExceededError') });
          return req;
        }
        throw new DOMException('Injected storage failure', mode === 'not quota' ? 'SecurityError' : 'QuotaExceededError');
      };
      IDBObjectStore.prototype.delete = function (...args: Parameters<typeof originalDelete>) {
        if (this.name === 'versions') {
          if (mode === 'cleanup failed') throw new DOMException('Full', 'QuotaExceededError');
          if (mode === 'owner changed before retry') change('editOwnership', { documentId: id, ownerInstanceId: 'other', fence: owner.fence + 1, updatedAt: 2 });
        }
        return originalDelete.apply(this, args);
      };
      try { await api.commitOrCreateConflictCopy(db, { ...base, text: 'Edited' }, 4, 'copy-' + id, mode === 'missing owner' ? undefined : owner); }
      catch (caught) { error = (caught as Error).name; }
      finally { IDBObjectStore.prototype.put = originalPut; IDBObjectStore.prototype.delete = originalDelete; }
      const read = db.transaction(['documents', 'versions']);
      const row = read.objectStore('documents').get(id), versions = read.objectStore('versions').getAll(api.versionsOf(id));
      await done(read);
      results[mode] = { attempts, error, versions: versions.result.map((v: { revision: number }) => v.revision), text: row.result.text };
    }
    db.close();
    return results;
  });
  const kept = [1, 2, 3];
  expect(results).toEqual({
    once: { attempts: 2, error: '', versions: [2, 3], text: 'Edited' },
    'asynchronous quota': { attempts: 2, error: '', versions: [2, 3], text: 'Edited' },
    persistent: { attempts: 2, error: 'QuotaExceededError', versions: [2, 3], text: 'Original' },
    'not quota': { attempts: 1, error: 'SecurityError', versions: kept, text: 'Original' },
    'only newest': { attempts: 1, error: 'QuotaExceededError', versions: [3], text: 'Original' },
    'no history': { attempts: 1, error: 'QuotaExceededError', versions: [], text: 'Original' },
    'missing owner': { attempts: 1, error: 'QuotaExceededError', versions: kept, text: 'Original' },
    'owner changed': { attempts: 1, error: 'EditOwnershipLostError', versions: kept, text: 'Original' },
    'revision changed': { attempts: 1, error: 'QuotaExceededError', versions: kept, text: 'Other edit' },
    'epoch changed': { attempts: 1, error: 'QuotaExceededError', versions: kept, text: 'Original' },
    private: { attempts: 1, error: 'QuotaExceededError', versions: kept, text: 'Original' },
    'cleanup failed': { attempts: 1, error: 'QuotaExceededError', versions: kept, text: 'Original' },
    'owner changed before retry': { attempts: 1, error: 'EditOwnershipLostError', versions: [2, 3], text: 'Original' },
  });
});
