import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '../editor/editor';
import type { StoredDraft } from '../editor/indexeddb';
import { createSinglePaneWorkspace } from './workspace';
import { createChangeWriter } from './change-writer';
import { createEditorState } from './editor-state';
import type { StatusLine } from '../ui/status-line';
import { createSaver } from './saver';
import { randomBytes } from 'node:crypto';
import { accountTestServer, TEST_API, testToken } from '../../server/src/test-account-server';
import { sha256Hex } from '../../server/src/api';
import { LiveShareStore } from '../../server/src/live-share-store';
import { AccountClient } from '../account/client';
import { generateKey, openLiveDocument, sealLiveDocument, wrapLiveKey } from '../account/keys';
import { openStoredDocument, saveDocument, setUpAccount } from '../account/session';
import type { AccountDocumentContent } from '../account/documents';
import { createLiveDocumentSession, createLiveEditorSurface, LIVE_POLL_MS, type LiveDocumentStore, type LiveSnapshot, type LiveRead, type LiveCommit } from './live-document-session';

vi.mock('../editor/indexeddb', async importOriginal => {
  const actual = await importOriginal<typeof import('../editor/indexeddb')>();
  return { ...actual, commitOrCreateConflictCopy: vi.fn() };
});
vi.mock('../editor/recovery', async importOriginal => ({ ...await importOriginal<typeof import('../editor/recovery')>(), clearRecovery: vi.fn() }));
import { commitOrCreateConflictCopy } from '../editor/indexeddb';

class SyntheticField extends EventTarget {
  readOnly = false;
  maxLength = -1;
  selectionStart = 0;
  selectionEnd = 0;
  selectionDirection: 'none' | 'forward' | 'backward' = 'none';
  constructor(public value: string) { super(); }
  setSelectionRange(start: number, end: number, direction = 'none' as const) {
    this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction;
  }
  setRangeText(text: string, start: number, end: number, selection: 'end' | 'select' | 'preserve' = 'select') {
    this.value = this.value.slice(0, start) + text + this.value.slice(end);
    this.setSelectionRange(selection === 'end' ? start + text.length : start, start + text.length);
  }
  beforeInput(data: string) {
    const ev = new InputEvent('beforeinput', { inputType: 'insertText', data, cancelable: true });
    this.dispatchEvent(ev);
    return ev.defaultPrevented;
  }
}

const ID = (n: number) => n.toString(16).padStart(32, '0');
const initial: LiveSnapshot = { identity: { id: ID(1), generation: ID(2), revision: 1, commitId: ID(3), epoch: 1 }, role: 'edit',
  content: { title: 'T', text: 'initial', format: 'markdown' } };
const future = (text: string, revision = 2, role = initial.role): LiveSnapshot => ({
  identity: { ...initial.identity, revision, commitId: ID(3 + revision) }, role, content: { ...initial.content, text },
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
};
const fakeElement = () => ({ dataset: {} } as HTMLElement);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.stubGlobal('window', {});
  vi.stubGlobal('InputEvent', class extends Event {
    readonly inputType: string;
    readonly data: string | null;
    readonly isComposing: boolean;
    constructor(type: string, init: InputEventInit = {}) {
      super(type, init); this.inputType = init.inputType ?? ''; this.data = init.data ?? null; this.isComposing = init.isComposing ?? false;
    }
  });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.mocked(commitOrCreateConflictCopy).mockReset(); });

function setup(mode: 'edit' | 'view' = 'edit') {
  const workspace = createSinglePaneWorkspace({ root: fakeElement(), paneSurface: fakeElement() });
  const state = createEditorState();
  state.active = { id: 'ordinary-local-draft', revision: 1, updatedAt: 1, ...initial.content, find: 'local search', replace: 'local replacement' };
  state.db = {} as IDBDatabase;
  state.ownership = { documentId: state.active.id, writeFence: async () => ({ instanceId: 'local', fence: 1 }), release: async () => undefined } as never;
  workspace.setDocumentId(state.active.id);
  const local = { allowed: true, visible: true, publish: true, mayEdit: true, suppress: false, private: false };
  const field = new SyntheticField(initial.content.text), title = new SyntheticField(initial.content.title);
  // The actual ordinary Editor captures Undo deltas through its normal input events.
  const editor = new Editor(field as unknown as HTMLTextAreaElement), titleEditor = new Editor(title as unknown as HTMLInputElement);
  const snapshot = (): StoredDraft => ({ ...state.active, text: field.value, title: title.value,
    private: local.private, updatedAt: Date.now(), history: editor.exportHistory(), titleHistory: titleEditor.exportHistory() });
  const append = vi.fn(async () => undefined);
  const changes = createChangeWriter({ mayRecord: () => local.publish && !local.private && !local.suppress, shown: () => ({ id: workspace.documentId(), generation: workspace.sessionGeneration() }),
    fields: snapshot, append, newRunId: () => 'run-1' });
  const journalEdit = vi.fn(), savedCopies: StoredDraft[] = [];
  vi.mocked(commitOrCreateConflictCopy).mockImplementation(async (_db, draft, revision) => {
    const stored = { ...draft, revision: revision + 1 };
    savedCopies.push(structuredClone(stored));
    return { draft: stored, conflict: false };
  });
  const status = { showSaving: vi.fn(), showSaveState: vi.fn(), kind: () => 'progress', riskText: () => '', setSaveStatus: vi.fn(),
    message: () => ({}), setRiskStatus: vi.fn(), updateStatus: vi.fn(), shouldAttachDraftListRefreshFailure: () => false } as unknown as StatusLine;
  const saver = createSaver(state, status, {
    viewMode: mode === 'view', mayWrite: () => local.publish && !local.private, draftTitle: title as unknown as HTMLInputElement,
    workspace, writingPosition: { save: () => undefined }, snapshot, currentJournal: () => undefined,
    suppressEditTracking: () => local.suppress, readOnlyNow: () => field.readOnly,
    preparePendingClear: () => () => undefined, clearVersionNotice: () => undefined, postSignal: () => undefined,
    journalEdit, changes, keepVersion: () => undefined, onRecovered: () => undefined, rememberActive: () => undefined,
    updateSaveIndicator: () => undefined, syncTitleTooltip: () => undefined, takeOwnership: async () => undefined,
    loseOwnership: () => undefined, refreshDrafts: async () => undefined, renderDrafts: () => undefined,
  });
  field.addEventListener('input', () => saver.scheduleSave());
  field.addEventListener('historychange', () => saver.scheduleSave());
  title.addEventListener('input', () => saver.scheduleSave(true));
  title.addEventListener('historychange', () => saver.scheduleSave(true));
  const afterBaseline = vi.fn(() => {
    // Ordinary save path marks local mirror dirty (no local write in View), just as an imported
    // document would. Remote field changes themselves are not native Undo operations.
    if (mode === 'edit') saver.scheduleSave();
  });
  const surface = createLiveEditorSurface({ editor, titleEditor, snapshot,
    setFormat: format => { state.active.format = format; },
    withoutEditTracking: apply => { local.suppress = true; try { apply(); } finally { local.suppress = false; } }, afterBaseline });
  let remote = structuredClone(initial);
  const read = vi.fn<LiveDocumentStore['read']>(async () => ({ kind: 'snapshot', snapshot: structuredClone(remote) }));
  const commit = vi.fn<LiveDocumentStore['commit']>(async (base, content) => {
    if (base.commitId !== remote.identity.commitId) return { kind: 'conflict' };
    remote = { ...future(content.text, base.revision + 1), content };
    return { kind: 'saved', identity: { ...remote.identity } };
  });
  const recovered: StoredDraft[] = [];
  const recoverCopy = vi.fn(async (copy: StoredDraft) => { recovered.push(structuredClone(copy)); return true; });
  const notify = vi.fn();
  const session = createLiveDocumentSession({ workspace, editor: surface, ordinarySaver: saver,
    store: { read, commit }, initial: structuredClone(initial), mode,
    allowed: () => local.allowed, mayEditLocal: () => local.mayEdit, mayPublish: () => local.publish, visible: () => local.visible, recoverCopy, status: notify });
  const type = (text: string) => editor.replaceRange(0, field.value.length, text);
  return { workspace, state, local, editor, titleEditor, field, title, snapshot, saver, journalEdit, append, savedCopies, read, commit,
    recoverCopy, recovered, notify, afterBaseline, session, type, remote: (next: LiveSnapshot) => { remote = next; } };
}

describe('ordinary live editor session seam (synthetic fields, actual Editor/Workspace/Saver)', () => {
  it('persists local edit/history via ordinary saver before CAS; local search state never crosses transport', async () => {
    const f = setup();
    f.type('my edit');
    expect(f.editor.canUndo).toBe(true);
    expect(f.journalEdit).toHaveBeenCalled();
    expect(await f.session.save()).toBe(true);
    expect(f.savedCopies[0]).toMatchObject({ id: 'ordinary-local-draft', find: 'local search', text: 'my edit' });
    expect(f.savedCopies[0]!.history).toEqual(f.editor.exportHistory());
    expect(f.commit.mock.calls[0]![1]).toEqual({ title: 'T', text: 'my edit', format: 'markdown' });
    expect(f.session.remoteDirty()).toBe(false);
    f.state.active.find = 'new local-only query';
    f.saver.scheduleSave();
    expect(await f.session.save()).toBe(true);
    expect(f.commit).toHaveBeenCalledTimes(1);
    expect(await f.saver.persist()).toEqual({ saved: true, conflict: false });
    expect(f.savedCopies.at(-1)?.find).toBe('new local-only query');
    expect(f.append).toHaveBeenCalled(); // existing ordinary change log
  });

  it('View follows latest clean content and cannot mutate/publish', async () => {
    const f = setup('view');
    expect(f.field.readOnly).toBe(true);
    f.remote(future('remote'));
    await f.session.poll();
    expect(f.field.value).toBe('remote');
    expect(f.afterBaseline).toHaveBeenCalledTimes(1);
    f.type('forbidden');
    expect(f.field.value).toBe('remote');
    expect(await f.session.save()).toBe(false);
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.savedCopies).toEqual([]);
  });

  it('unchanged head polling does not interrupt native multi-character transliteration in text or title', async () => {
    const f = setup();
    for (const field of [f.field, f.title]) {
      const before = field.value;
      field.setSelectionRange(before.length, before.length);
      expect(field.beforeInput('s')).toBe(true);
      expect(field.value).toBe(before + 'с');
      await f.session.poll(); // genuine unchanged authoritative head, exactly between s and h
      expect(field.beforeInput('h')).toBe(true);
      expect(field.value).toBe(before + 'ш');
    }
    expect(f.commit).not.toHaveBeenCalled();
  });

  it('cannot promote a View-created host with its ordinary View saver; a writable host must be opened', async () => {
    const f = setup('view');
    expect(f.session.setMode('edit')).toBe(false);
    expect(f.editor.readOnly).toBe(true);
    expect(f.titleEditor.readOnly).toBe(true);
    expect(f.workspace.snapshotPane().role).toBe('readonly');
    f.type('not writable');
    expect(f.field.value).toBe(initial.content.text);
    expect(await f.session.save()).toBe(false);
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.savedCopies).toEqual([]);
    // An ordinary host originally constructed with a real writable Saver may return
    // from temporary View mode; its existing ownership gate is still authoritative.
    const writable = setup('edit');
    expect(writable.session.setMode('view')).toBe(true);
    expect(writable.editor.readOnly).toBe(true);
    expect(writable.session.setMode('edit')).toBe(true);
    writable.type('real writable edit');
    expect(await writable.session.save()).toBe(true);
    expect(writable.commit).toHaveBeenCalledTimes(1);
  });

  it('protects dirty text and full local undo history; explicit recovery copies it before adoption', async () => {
    const f = setup();
    f.type('unsent');
    const history = f.editor.exportHistory();
    f.remote(future('remote'));
    await f.session.poll();
    expect(f.notify).toHaveBeenLastCalledWith('conflict');
    expect(f.field.value).toBe('unsent');
    expect(f.editor.exportHistory()).toEqual(history);
    expect(await f.session.save()).toBe(false);
    expect(f.commit).not.toHaveBeenCalled();
    expect(await f.session.recoverAndAdopt()).toBe(true);
    expect(f.recovered[0]).toMatchObject({ text: 'unsent', find: 'local search', history });
    expect(f.field.value).toBe('remote');
    expect(f.editor.canUndo).toBe(false);
    f.editor.undo(); // must never undo a remote commit
    expect(f.field.value).toBe('remote');
    expect(f.session.remoteDirty()).toBe(false);
  });

  it('clean editor with own Undo requires recovery; unchanged title history survives remote text baseline', async () => {
    const f = setup();
    f.titleEditor.replaceRange(0, 1, 'title edit');
    f.type('my edit');
    expect(await f.session.save()).toBe(true);
    const titleHistory = f.titleEditor.exportHistory(), textHistory = f.editor.exportHistory();
    f.remote({ ...future('other edit', 3), content: { title: 'title edit', text: 'other edit', format: 'markdown' } });
    await f.session.poll();
    expect(f.notify).toHaveBeenLastCalledWith('history-recovery');
    expect(f.editor.exportHistory()).toEqual(textHistory);
    expect(await f.session.recoverAndAdopt()).toBe(true);
    expect(f.recovered[0]?.history).toEqual(textHistory);
    expect(f.titleEditor.exportHistory()).toEqual(titleHistory);
    expect(f.editor.canUndo).toBe(false);
    expect(f.field.value).toBe('other edit');
  });

  it('typing during an in-flight poll or copy cancels remote application', async () => {
    const f = setup();
    const read = deferred<LiveRead>();
    f.read.mockImplementationOnce(() => read.promise);
    const pending = f.session.poll();
    f.type('new local');
    read.resolve({ kind: 'snapshot', snapshot: future('remote') });
    await pending;
    expect(f.field.value).toBe('new local');
    expect(f.notify).toHaveBeenLastCalledWith('remote-pending');
    const copy = deferred<boolean>();
    f.recoverCopy.mockImplementationOnce(() => copy.promise);
    const adopting = f.session.recoverAndAdopt();
    f.type('newer local');
    copy.resolve(true);
    expect(await adopting).toBe(false);
    expect(f.field.value).toBe('newer local');
  });

  it('later edits during remote CAS remain dirty and are not cleared by the older acknowledgement', async () => {
    const f = setup(), result = deferred<LiveCommit>();
    f.type('first');
    f.commit.mockImplementationOnce(() => result.promise);
    const saving = f.session.save();
    await vi.waitFor(() => expect(f.commit).toHaveBeenCalledTimes(1));
    f.type('second');
    result.resolve({ kind: 'saved', identity: future('first').identity });
    expect(await saving).toBe(true);
    expect(f.field.value).toBe('second');
    expect(f.workspace.dirty()).toBe(true);
    expect(f.session.remoteDirty()).toBe(true);
    expect(f.session.base().content.text).toBe('first');
  });

  it('failed copy or private/IME gate never overwrites text or sends a remote save', async () => {
    const f = setup();
    f.type('local');
    f.remote(future('remote'));
    await f.session.poll();
    f.recoverCopy.mockResolvedValueOnce(false);
    expect(await f.session.recoverAndAdopt()).toBe(false);
    expect(f.field.value).toBe('local');
    f.local.private = true;
    expect(await f.session.save()).toBe(false);
    const count = f.read.mock.calls.length;
    await f.session.poll();
    expect(f.read).toHaveBeenCalledTimes(count);
    expect(f.savedCopies).toEqual([]);
    expect(f.commit).not.toHaveBeenCalled();
    f.local.private = false;
    f.field.dispatchEvent(new Event('compositionstart'));
    expect(await f.session.save()).toBe(false);
    expect(await f.session.recoverAndAdopt()).toBe(false);
    expect(f.field.value).toBe('local');
  });

  it('visible-only 2s polling, offline preservation, and document switch invalidates in-flight response', async () => {
    const f = setup('view');
    f.session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.read).toHaveBeenCalledTimes(1);
    f.local.visible = false; f.session.visibilityChanged();
    await vi.advanceTimersByTimeAsync(3 * LIVE_POLL_MS);
    expect(f.read).toHaveBeenCalledTimes(1);
    f.local.visible = true;
    f.read.mockResolvedValueOnce({ kind: 'unavailable' });
    f.session.visibilityChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.field.value).toBe('initial');
    expect(f.notify).toHaveBeenLastCalledWith('unavailable');
    const delayed = deferred<LiveRead>();
    f.read.mockImplementationOnce(() => delayed.promise);
    const request = f.session.poll();
    f.workspace.bumpSessionGeneration(); f.workspace.setDocumentId('different-doc');
    delayed.resolve({ kind: 'snapshot', snapshot: future('not mine') });
    await request;
    expect(f.field.value).toBe('initial');
    f.session.close();
  });

  it('does not override ordinary ownership/read-only gate or a remote role downgrade', async () => {
    const f = setup();
    f.local.mayEdit = false;
    f.session.visibilityChanged();
    expect(f.field.readOnly).toBe(true);
    f.type('blocked');
    expect(f.field.value).toBe(initial.content.text);
    expect(await f.session.save()).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    f.local.mayEdit = true;
    f.session.visibilityChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.field.readOnly).toBe(false);
    f.remote(future('new read-only head', 2, 'view'));
    await f.session.poll();
    expect(f.field.readOnly).toBe(true);
    expect(await f.session.save()).toBe(false);
    await f.session.poll();
    expect(f.field.value).toBe('new read-only head');
    expect(f.commit).not.toHaveBeenCalled();
  });

  it('a private transition during ordinary save does not upload the captured or later private text', async () => {
    const f = setup(), done = deferred<void>();
    f.type('before private');
    vi.mocked(commitOrCreateConflictCopy).mockImplementationOnce(async (_db, draft, revision) => {
      await done.promise;
      return { draft: { ...draft, revision: revision + 1 }, conflict: false };
    });
    const saving = f.session.save();
    await vi.waitFor(() => expect(commitOrCreateConflictCopy).toHaveBeenCalledTimes(1));
    f.local.private = true; f.session.visibilityChanged();
    f.type('private unsent text');
    done.resolve();
    expect(await saving).toBe(false);
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.field.value).toBe('private unsent text');
    expect(f.workspace.dirty()).toBe(true);
    expect(f.session.base().content.text).toBe(initial.content.text);
  });

  it('CAS conflict cannot be retried until authoritative reread; changed pane ignores late response', async () => {
    const f = setup();
    f.type('local');
    f.commit.mockResolvedValueOnce({ kind: 'conflict' });
    expect(await f.session.save()).toBe(false);
    expect(await f.session.save()).toBe(false);
    expect(f.commit).toHaveBeenCalledTimes(1);
    await f.session.poll();
    const result = deferred<LiveCommit>();
    f.commit.mockImplementationOnce(() => result.promise);
    const saving = f.session.save();
    await vi.waitFor(() => expect(f.commit).toHaveBeenCalledTimes(2));
    f.session.setMode('view');
    result.resolve({ kind: 'saved', identity: future('local').identity });
    expect(await saving).toBe(false);
    expect(f.session.base().identity.revision).toBe(1);
    expect(f.field.value).toBe('local');
  });
});

describe('synthetic two windows connected through actual encrypted Worker API', () => {
  it('publishes one ordinary edit, updates an independently read-only window, keeps original and history', async () => {
    const now = 1_700_000_000_000, server = accountTestServer({ now });
    server.deps.liveShare = new LiveShareStore(server.d1, server.r2, () => randomBytes(16).toString('hex'));
    const ownerToken = await testToken('user_a', now), client = new AccountClient(TEST_API, async () => ownerToken, server.fetch);
    const unlocked = await setUpAccount(client), originalId = ID(9), liveKey = await generateKey();
    await saveDocument(client, unlocked, originalId, 0, { title: initial.content.title, content: { text: initial.content.text, format: initial.content.format } });
    const original = await client.get(originalId);
    const grant = randomBytes(32).toString('base64url');
    const path = TEST_API + '/live/' + initial.identity.id;
    const created = await server.fetch(path, { method: 'POST', headers: { Authorization: 'Bearer ' + ownerToken, 'Content-Type': 'application/json' }, body: JSON.stringify({
      generation: initial.identity.generation, nextCommitId: initial.identity.commitId, original: { id: originalId, revision: 1, fingerprint: original?.fingerprint },
      tokenHash: await sha256Hex(grant), role: 'edit', expiresAt: now + 60_000, keyId: unlocked.keyId,
      wrappedKey: await wrapLiveKey(unlocked.masterKey, liveKey, initial.identity.id, initial.identity.generation, initial.identity.epoch, originalId),
      content: await sealLiveDocument(liveKey, initial.identity, initial.content),
    }) });
    expect(created.status).toBe(201);
    // Deliberately test-only transport: actual encrypted wire roundtrips without a production URL publisher.
    const connect = (f: ReturnType<typeof setup>) => {
      f.read.mockImplementation(async () => {
        const response = await server.fetch(path, { headers: { Authorization: 'Live ' + grant } });
        if (!response.ok) return { kind: 'denied' };
        const { id, generation, revision, commitId, epoch, role } = await response.json();
        const identity = { id, generation, revision, commitId, epoch };
        const query = new URLSearchParams({ generation, revision: String(revision), commitId, epoch: String(epoch) });
        const exact = await server.fetch(path + '/content?' + query, { headers: { Authorization: 'Live ' + grant } });
        const payload = await exact.json();
        return { kind: 'snapshot', snapshot: { identity, role, content: await openLiveDocument(liveKey, identity, payload.content) as AccountDocumentContent } };
      });
      f.commit.mockImplementation(async (base, content) => {
        const next = { ...base, revision: base.revision + 1, commitId: randomBytes(16).toString('hex') };
        const response = await server.fetch(path, { method: 'PUT', headers: { Authorization: 'Live ' + grant, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...base, nextCommitId: next.commitId, content: await sealLiveDocument(liveKey, next, content) }) });
        return response.ok ? { kind: 'saved', identity: next } : { kind: 'conflict' };
      });
    };
    const editing = setup(); connect(editing);
    editing.type('ordinary shared edit');
    expect(await editing.session.save()).toBe(true);
    expect(editing.editor.canUndo).toBe(true);
    const viewing = setup('view'); connect(viewing);
    await viewing.session.poll();
    expect(viewing.field.value).toBe('ordinary shared edit');
    expect(viewing.field.readOnly).toBe(true);
    expect(viewing.commit).not.toHaveBeenCalled();
    expect(viewing.session.base().identity.revision).toBe(2);
    expect(await openStoredDocument(client, unlocked, originalId)).toEqual({ revision: 1, title: initial.content.title,
      content: { text: initial.content.text, format: initial.content.format } });
    const history = await client.liveOwnerHistory(initial.identity.id) as { versions: { revision: number }[] };
    expect(history.versions.map(v => v.revision)).toEqual([1]);
  });
});
