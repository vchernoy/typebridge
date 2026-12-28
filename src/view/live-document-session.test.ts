import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '../editor/editor';
import type { StoredDraft } from '../editor/indexeddb';
import { createSinglePaneWorkspace } from './workspace';
import { createChangeWriter } from './change-writer';
import { createEditorState } from './editor-state';
import type { StatusLine } from '../ui/status-line';
import { createSaver } from './saver';
import { createLiveDocumentSession, createLiveEditorSurface, LIVE_POLL_MS, type LiveDocumentStore, type LiveSnapshot, type LiveRead, type LiveCommit } from './live-document-session';

vi.mock('../editor/indexeddb', async importOriginal => {
  const actual = await importOriginal<typeof import('../editor/indexeddb')>();
  return { ...actual, commitOrCreateConflictCopy: vi.fn() };
});
vi.mock('../editor/recovery', async importOriginal => ({ ...await importOriginal<typeof import('../editor/recovery')>(), clearRecovery: vi.fn() }));
import { commitOrCreateConflictCopy } from '../editor/indexeddb';

class SyntheticField extends EventTarget {
  readOnly = false;
  selectionStart = 0;
  selectionEnd = 0;
  selectionDirection: 'none' | 'forward' | 'backward' = 'none';
  constructor(public value: string) { super(); }
  setSelectionRange(start: number, end: number, direction = 'none' as const) {
    this.selectionStart = start; this.selectionEnd = end; this.selectionDirection = direction;
  }
  setRangeText(text: string, start: number, end: number) {
    this.value = this.value.slice(0, start) + text + this.value.slice(end);
    this.setSelectionRange(start, start + text.length);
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
  vi.stubGlobal('InputEvent', class extends Event { inputType = ''; isComposing = false; });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.mocked(commitOrCreateConflictCopy).mockReset(); });

function setup(mode: 'edit' | 'view' = 'edit') {
  const workspace = createSinglePaneWorkspace({ root: fakeElement(), paneSurface: fakeElement() });
  const state = createEditorState();
  state.active = { id: 'ordinary-local-draft', revision: 1, updatedAt: 1, ...initial.content, find: 'local search', replace: 'local replacement' };
  state.db = {} as IDBDatabase;
  state.ownership = { documentId: state.active.id, writeFence: async () => ({ instanceId: 'local', fence: 1 }), release: async () => undefined } as never;
  workspace.setDocumentId(state.active.id);
  const local = { allowed: true, visible: true, publish: true, suppress: false, private: false };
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
    allowed: () => local.allowed, mayPublish: () => local.publish, visible: () => local.visible, recoverCopy, status: notify });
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
