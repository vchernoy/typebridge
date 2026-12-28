import { liveTestLocation } from '../account/live-share-test-location';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '../editor/editor';
import type { StoredDraft } from '../editor/indexeddb';
import { createSinglePaneWorkspace } from './workspace';
import { createChangeWriter } from './change-writer';
import { createEditorState } from './editor-state';
import type { StatusLine } from '../ui/status-line';
import { createSaver, type SaveResult } from './saver';
import { randomBytes } from 'node:crypto';
import { accountTestServer, TEST_LIVE_INCARNATION, TEST_API, testToken } from '../../server/src/test-account-server';
import { sha256Hex } from '../../server/src/api';
import { LiveShareStore } from '../../server/src/live-share-store';
import { AccountClient } from '../account/client';
import { generateKey, openLiveDocument, sealLiveDocument, wrapLiveKey } from '../account/keys';
import { openStoredDocument, saveDocument, setUpAccount } from '../account/session';
import type { AccountDocumentContent } from '../account/documents';
import { openRecipientLiveHost, openOwnerLiveHost, mountStore, type LiveHostSeed } from './live-document-host';
import { createMainLiveMountGate } from './live-main-mount';
import { initializeLiveMirror } from './live-mirror-boot';
import { createMainLiveSurface, editorHostTitle } from './live-main-surface';
import { createOwnedLiveShare, revokeOwnedLiveShare } from '../account/live-share-owner';
import { readConfirmedOriginal, readOwnedLiveRevision } from '../account/live-share-document';
import { createLiveDocumentSession, createLiveEditorSurface, LIVE_POLL_MS, LIVE_RATE_BACKOFF_MS, LIVE_AUTOPUBLISH_MS, LIVE_AUTO_MAX_FAILURES, type LiveDocumentStore, type LiveSnapshot, type LiveRead, type LiveCommit } from './live-document-session';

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

function setup(mode: 'edit' | 'view' = 'edit', seed: LiveSnapshot = initial, draftId = 'ordinary-local-draft', mainHost = false, autoPublish = false) {
  const workspace = createSinglePaneWorkspace({ root: fakeElement(), paneSurface: fakeElement() });
  const state = createEditorState();
  state.active = { id: draftId, revision: 1, updatedAt: 1, ...seed.content, find: 'local search', replace: 'local replacement' };
  state.db = {} as IDBDatabase;
  state.ownership = { documentId: state.active.id, writeFence: async () => ({ instanceId: 'local', fence: 1 }), release: async () => undefined } as never;
  workspace.setDocumentId(state.active.id);
  const local = { allowed: true, visible: true, publish: true, mayEdit: true, suppress: false, private: false, rendered: false, remoteBlocked: false };
  const field = new SyntheticField(seed.content.text), title = new SyntheticField(seed.content.title);
  // The actual ordinary Editor captures Undo deltas through its normal input events.
  const editor = new Editor(field as unknown as HTMLTextAreaElement), titleEditor = new Editor(title as unknown as HTMLInputElement);
  const snapshot = (): StoredDraft => ({ ...state.active, text: field.value, title: mainHost ? editorHostTitle(title.value, true) : title.value,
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
  let notifyLocal: ((result: SaveResult) => void) | undefined;
  const saver = createSaver(state, status, {
    onSettled: result => notifyLocal?.(result),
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
    if (mode === 'edit' && !mainHost) saver.scheduleSave();
  });
  const baseDeps = { editor, titleEditor, snapshot,
    setFormat: (format: AccountDocumentContent['format']) => { state.active.format = format; },
    withoutEditTracking: (apply: () => void) => { local.suppress = true; try { apply(); } finally { local.suppress = false; } }, afterBaseline };
  const applyOrdinaryAccess = () => {
    const blocked = mode === 'view' || local.rendered || local.remoteBlocked || !local.mayEdit;
    workspace.setPaneRole(blocked ? 'readonly' : 'editable');
    if (editor.readOnly !== blocked) editor.setReadOnly(blocked);
    if (titleEditor.readOnly !== blocked) titleEditor.setReadOnly(blocked);
  };
  const main = mainHost ? createMainLiveSurface({ ...baseDeps, workspace, saveSoon: saver.saveSoon,
    rendered: () => local.rendered, viewMode: mode === 'view', persistenceAccess: () => local.mayEdit && local.publish,
    applyRemoteReadOnly: blocked => { local.remoteBlocked = blocked; applyOrdinaryAccess(); },
  }) : undefined;
  const surface = main?.surface ?? createLiveEditorSurface(baseDeps);
  let remote = structuredClone(seed);
  const read = vi.fn<LiveDocumentStore['read']>(async () => ({ kind: 'snapshot', snapshot: structuredClone(remote) }));
  const commit = vi.fn<LiveDocumentStore['commit']>(async (base, content) => {
    if (base.commitId !== remote.identity.commitId) return { kind: 'conflict' };
    remote = { ...future(content.text, base.revision + 1), content };
    return { kind: 'saved', identity: { ...remote.identity } };
  });
  const recovered: StoredDraft[] = [];
  const recoverCopy = vi.fn(async (copy: StoredDraft) => { recovered.push(structuredClone(copy)); return true; });
  const notify = vi.fn();
  const host = { workspace, editor: surface, ordinarySaver: saver,
    allowed: () => local.allowed, mayEditLocal: main?.mayEditLocal ?? (() => local.mayEdit),
    mayPublish: () => local.publish, visible: () => local.visible, recoverCopy, status: notify, detach: vi.fn(), autoPublish,
    attachSession: (next: ReturnType<typeof createLiveDocumentSession>) => { notifyLocal = next.noteLocalSave; } };
  const session = createLiveDocumentSession({ ...host, store: { read, commit }, initial: structuredClone(seed), mode });
  if (!mainHost) notifyLocal = session.noteLocalSave;
  const type = (text: string) => editor.replaceRange(0, field.value.length, text);
  const setRendered = (rendered: boolean, activeSession: typeof session = session) => { local.rendered = rendered; applyOrdinaryAccess(); activeSession.visibilityChanged(); };
  return { setRendered, workspace, state, local, editor, titleEditor, field, title, snapshot, saver, journalEdit, append, savedCopies, read, commit,
    recoverCopy, recovered, notify, afterBaseline, host, session, type, remote: (next: LiveSnapshot) => { remote = next; } };
}


// This is a synthetic DOM surface but uses the actual one-shot handoff and
// forced mirror boot installed in main.ts, alongside actual ordinary
// Editor/Workspace/Saver and the encrypted Worker in the test below.
async function mountThroughMainBoot(seed: LiveHostSeed, life: AbortSignal, autoPublish = false) {
  const gate = createMainLiveMountGate();
  let fixture!: ReturnType<typeof setup>;
  const host = await gate.mount({
    seed, signal: life, enabled: () => true, isolated: () => true, allowLocalMirror: seed.mode === 'edit',
    async loadMain() {
      const claim = gate.claim(true);
      if (claim.kind !== 'live') throw new Error('No main mount lease');
      const lease = claim.lease;
      fixture = setup(seed.mode, seed.snapshot, seed.draft.id, true, autoPublish);
      const { state, workspace, editor, titleEditor, saver } = fixture;
      const owner = state.ownership!;
      state.active = { id: 'unrelated-placeholder', title: '', text: '', updatedAt: 1, revision: 0 };
      state.db = undefined; state.ownership = undefined;
      const openDatabase = vi.fn(async () => ({ close: vi.fn() }) as unknown as IDBDatabase);
      const acquire = vi.fn(async () => ({ ownership: owner, block: '' as const, generation: 0 }));
      await initializeLiveMirror(state, lease.seed, {
        active: lease.active, privateNow: () => false, openDatabase,
        get: async (_db, id) => { expect(id).toBe(seed.draft.id); return undefined; },
        acquire, install: access => { state.ownership = access.ownership; },
        show: () => {
          workspace.bumpSessionGeneration(); workspace.setDocumentId(state.active.id);
          editor.load(state.active.text); titleEditor.load(state.active.title); workspace.setDirty(false);
        },
        persist: saver.persist, workspace,
      });
      if (seed.mode === 'edit') {
        expect(state.active).toMatchObject({ id: seed.draft.id, revision: 1, localLiveMirror: true });
        expect(fixture.savedCopies).toHaveLength(1);
        expect(fixture.savedCopies[0]).toMatchObject({ id: seed.draft.id, ...seed.snapshot.content, localLiveMirror: true });
      } else {
        expect(openDatabase).not.toHaveBeenCalled(); expect(acquire).not.toHaveBeenCalled();
        expect(fixture.savedCopies).toHaveLength(0);
      }
      lease.complete(fixture.host);
    },
  });
  return { fixture, host };
}

describe('actual main surface title policy', () => {
  it('ordinary title trim/fallback remains unchanged; live raw title and undo survive blank/whitespace', async () => {
    expect(editorHostTitle('  ', false)).toBe('Untitled document');
    expect(editorHostTitle('  ', true)).toBe('  ');
    const f = setup('edit', { ...initial, content: { ...initial.content, title: '' } }, 'mirror', true);
    expect(f.snapshot().title).toBe('');
    f.titleEditor.replaceRange(0, 0, '   ');
    expect(await f.session.save()).toBe(true);
    expect(f.savedCopies.at(-1)?.title).toBe('   ');
    expect(f.commit.mock.calls[0]?.[1].title).toBe('   ');
    expect(f.titleEditor.canUndo).toBe(true);
  });

  it('native-input-unrepresentable remote revision is not adopted, truncated or published', async () => {
    const f = setup('edit', initial, 'mirror', true);
    f.remote({ ...future('remote'), content: { ...initial.content, title: 'line\nbreak', text: 'remote' } });
    await f.session.poll();
    expect(f.notify).toHaveBeenLastCalledWith('unavailable');
    expect(f.field.value).toBe(initial.content.text);
    expect(f.title.value).toBe(initial.content.title);
    expect(f.session.base().identity.revision).toBe(1);
    expect(await f.session.save()).toBe(false);
    expect(f.commit).not.toHaveBeenCalled();
  });
});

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
    expect(f.commit.mock.calls[0]?.[3]).toBe('manual');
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

  it('rate-limited automatic polling backs off a full minute, visibility events do not bypass the cooldown', async () => {
    const f = setup('view');
    f.read.mockResolvedValueOnce({ kind: 'unavailable', retryAfterMs: LIVE_RATE_BACKOFF_MS });
    f.session.start(); await vi.advanceTimersByTimeAsync(0);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.notify).toHaveBeenLastCalledWith('unavailable');
    await vi.advanceTimersByTimeAsync(30_000);
    f.local.visible = false; f.session.visibilityChanged();
    f.local.visible = true; f.session.visibilityChanged();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(f.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(501);
    expect(f.read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(LIVE_POLL_MS);
    expect(f.read).toHaveBeenCalledTimes(3);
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


describe('coalesced publication after ordinary Saver completion', () => {
  it('rapid edits remain local until debounced ordinary save settles; publishes only final text once, not search fields', async () => {
    const f = setup('edit', initial, 'ordinary-local-draft', false, true);
    f.type('one');
    await vi.advanceTimersByTimeAsync(100);
    f.type('two');
    await vi.advanceTimersByTimeAsync(100);
    f.type('final');
    await vi.advanceTimersByTimeAsync(299);
    expect(f.savedCopies).toHaveLength(0); expect(f.commit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.savedCopies.at(-1)?.text).toBe('final');
    expect(f.saver.inFlight()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(LIVE_AUTOPUBLISH_MS - 1);
    expect(f.commit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.commit).toHaveBeenCalledTimes(1);
    expect(f.commit.mock.calls[0]?.[1]).toEqual({ ...initial.content, text: 'final' });
    expect(f.commit.mock.calls[0]?.[3]).toBe('auto');
    expect(f.session.remoteDirty()).toBe(false);
    f.state.active.find = 'local-only query'; f.saver.scheduleSave();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledTimes(1);
    f.session.close();
  });

  it('hidden or composing window keeps the persisted local draft and publishes after a safe visible reread', async () => {
    const f = setup('edit', initial, 'ordinary-local-draft', false, true);
    f.type('local draft');
    await vi.advanceTimersByTimeAsync(300);
    f.local.visible = false; f.session.visibilityChanged();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.savedCopies.at(-1)?.text).toBe('local draft');
    expect(f.commit).not.toHaveBeenCalled();
    f.field.dispatchEvent(new Event('compositionstart'));
    f.local.visible = true; f.session.visibilityChanged();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).not.toHaveBeenCalled();
    f.field.dispatchEvent(new Event('compositionend'));
    await f.session.poll();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledTimes(1);
    expect(f.session.remoteDirty()).toBe(false);
    f.session.close();
  });

  it('unknown write outcome cannot retry automatically until authoritative read; matching committed content reconciles without duplicate', async () => {
    const f = setup('edit', initial, 'ordinary-local-draft', false, true);
    f.commit.mockImplementationOnce(async (_base, content) => { f.remote({ ...future(content.text), content }); return { kind: 'unavailable' }; });
    f.type('committed but ACK lost');
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledTimes(1);
    expect(f.notify).toHaveBeenLastCalledWith('unavailable');
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.commit).toHaveBeenCalledTimes(1);
    await f.session.poll();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledTimes(1);
    expect(f.session.base().identity.revision).toBe(2);
    expect(f.session.remoteDirty()).toBe(false);
    f.session.close();
  });

  it('a conflicting newer remote revision blocks automatic retry and preserves ordinary local history', async () => {
    const f = setup('edit', initial, 'ordinary-local-draft', false, true);
    f.remote(future('other editor'));
    f.type('my edit');
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledTimes(1);
    expect(f.notify).toHaveBeenLastCalledWith('conflict');
    await f.session.poll();
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.commit).toHaveBeenCalledTimes(1);
    expect(f.editor.canUndo).toBe(true);
    expect(f.field.value).toBe('my edit');
    expect(f.session.pending()?.content.text).toBe('other editor');
    expect(await f.session.recoverAndAdopt()).toBe(true);
    expect(f.recovered[0]?.text).toBe('my edit');
    expect(f.field.value).toBe('other editor');
    f.session.close();
  });

  it('authoritative unchanged head after unavailable permits one coalesced retry; failed reads do not', async () => {
    const f = setup('edit', initial, 'ordinary-local-draft', false, true);
    f.commit.mockResolvedValueOnce({ kind: 'unavailable' });
    f.type('offline edit');
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledTimes(1);
    f.read.mockResolvedValueOnce({ kind: 'unavailable' });
    await f.session.poll(); await vi.advanceTimersByTimeAsync(5000);
    expect(f.commit).toHaveBeenCalledTimes(1);
    await f.session.poll(); await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledTimes(2);
    expect(f.session.remoteDirty()).toBe(false);
    f.session.close();
  });

  it('continual 503/unknown outcomes back off, stop after a bounded number, and allow manual retry after verified unchanged head', async () => {
    const f = setup('edit', initial, 'ordinary-local-draft', false, true);
    const attempts: number[] = [];
    f.commit.mockImplementation(async () => { attempts.push(Date.now()); return { kind: 'unavailable' }; });
    f.type('pending local text');
    await vi.advanceTimersByTimeAsync(1000);
    expect(attempts).toHaveLength(1);
    for (let n = 1; n < LIVE_AUTO_MAX_FAILURES; n++) {
      await f.session.poll();
      await vi.advanceTimersByTimeAsync(10000);
      expect(attempts).toHaveLength(n + 1);
    }
    await f.session.poll();
    expect(f.notify).toHaveBeenLastCalledWith('auto-paused');
    // Local-only search or equivalent content save does not refresh the budget.
    f.state.active.find = 'another search'; f.saver.scheduleSave();
    await vi.advanceTimersByTimeAsync(1000);
    for (let n = 0; n < 5; n++) {
      await f.session.poll(); await vi.advanceTimersByTimeAsync(10000);
    }
    expect(attempts).toHaveLength(LIVE_AUTO_MAX_FAILURES);
    expect(f.field.value).toBe('pending local text');
    const expected = future('pending local text');
    f.commit.mockImplementationOnce(async () => ({ kind: 'saved', identity: expected.identity }));
    expect(await f.session.save()).toBe(true);
    expect(f.commit.mock.calls.at(-1)?.[3]).toBe('manual');
    expect(f.session.remoteDirty()).toBe(false);
    f.session.close();
  });

  it('retry delay increases only after verified unchanged reads; new persisted shared content gets a fresh bounded budget', async () => {
    const f = setup('edit', initial, 'ordinary-local-draft', false, true);
    f.commit.mockResolvedValue({ kind: 'unavailable' });
    f.type('first edit'); await vi.advanceTimersByTimeAsync(300 + LIVE_AUTOPUBLISH_MS);
    expect(f.commit).toHaveBeenCalledTimes(1);
    await f.session.poll(); await vi.advanceTimersByTimeAsync(999);
    expect(f.commit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.commit).toHaveBeenCalledTimes(2);
    await f.session.poll(); await vi.advanceTimersByTimeAsync(1999);
    expect(f.commit).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.commit).toHaveBeenCalledTimes(3);
    await f.session.poll();
    f.type('new deliberate edit');
    await vi.advanceTimersByTimeAsync(300 + LIVE_AUTOPUBLISH_MS);
    expect(f.commit).toHaveBeenCalledTimes(4);
    expect(f.commit.mock.calls.at(-1)?.[1].text).toBe('new deliberate edit');
    f.session.close();
  });

  it('rate-limited auto writes retain the cooldown even if new local edits are persisted', async () => {
    const f = setup('edit', initial, 'ordinary-local-draft', false, true);
    f.commit.mockResolvedValueOnce({ kind: 'unavailable', retryAfterMs: LIVE_RATE_BACKOFF_MS });
    f.type('first saved edit'); await vi.advanceTimersByTimeAsync(300 + LIVE_AUTOPUBLISH_MS);
    expect(f.commit).toHaveBeenCalledTimes(1);
    await f.session.poll();
    f.type('second saved edit'); await vi.advanceTimersByTimeAsync(300 + LIVE_AUTOPUBLISH_MS);
    expect(f.commit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(LIVE_RATE_BACKOFF_MS - 701);
    expect(f.commit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.commit).toHaveBeenCalledTimes(2);
    expect(f.commit.mock.calls.at(-1)?.[1].text).toBe('second saved edit');
    f.session.close();
  });

  it('hiding after dispatch preserves ambiguous outcome; no late acknowledgement overwrites local draft', async () => {
    const f = setup('edit', initial, 'ordinary-local-draft', false, true);
    const result = deferred<LiveCommit>();
    f.commit.mockImplementationOnce(() => result.promise);
    f.type('submitted'); await vi.advanceTimersByTimeAsync(1000);
    expect(f.commit).toHaveBeenCalledTimes(1);
    f.local.visible = false; f.session.visibilityChanged();
    const request = f.commit.mock.calls[0]![2];
    expect(request.aborted).toBe(true);
    f.remote(future('submitted'));
    result.resolve({ kind: 'saved', identity: future('submitted').identity });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.session.base().identity.revision).toBe(1);
    expect(f.field.value).toBe('submitted');
    f.local.visible = true; f.session.visibilityChanged();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.session.base().identity.revision).toBe(2);
    expect(f.commit).toHaveBeenCalledTimes(1);
    f.session.close();
  });
});

describe('synthetic two windows connected through actual encrypted Worker API', () => {
  it('publishes one ordinary edit, updates an independently read-only window, keeps original and history', async () => {
    const now = 1_700_000_000_000, server = accountTestServer({ now });
    server.deps.liveShare = new LiveShareStore(server.d1, server.r2, () => randomBytes(16).toString('hex'), TEST_LIVE_INCARNATION);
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

describe('disabled actual shared-host mounting seam', () => {
  it.each([false, true])('owner and anonymous ordinary hosts use real encrypted transports, publish/reconcile and recover (autoPublish=%s)', async autoPublish => {
    const now = 1_700_000_000_000, server = accountTestServer({ now });
    server.deps.liveShare = new LiveShareStore(server.d1, server.r2, () => randomBytes(16).toString('hex'), TEST_LIVE_INCARNATION);
    const token = await testToken('user_a', now), origin = 'https://typebridge.net';
    let dropOwnerAck = true, dropGuestAck = true, ownerPuts = 0, guestPuts = 0;
    const client = new AccountClient(origin + '/api/v1', async () => token, async (url, init) => {
      const response = await server.fetch(url, init);
      if (init?.method === 'PUT' && String(url).includes('/live/')) {
        ownerPuts++; expect(response.status).toBe(200);
        if (dropOwnerAck) { dropOwnerAck = false; return new Response('{}', { status: 200 }); }
      }
      return response;
    });
    const unlocked = await setUpAccount(client), owner = { client, use: () => unlocked, unlocked, onChange: () => () => undefined };
    const originalId = ID(90);
    await saveDocument(client, unlocked, originalId, 0, { title: '', content: { text: initial.content.text, format: initial.content.format } });
    const original = await readConfirmedOriginal(owner, originalId);
    const made = await createOwnedLiveShare(owner, original, '/editor.html', 'edit', now + 60_000);
    expect(made.kind).toBe('shared');
    if (made.kind !== 'shared') throw new Error('Create did not succeed');
    const ownerLife = new AbortController(), viewLife = new AbortController(), editLife = new AbortController();
    let editor!: ReturnType<typeof setup>, rendered!: ReturnType<typeof setup>, guest!: ReturnType<typeof setup>;
    const own = await openOwnerLiveHost(owner, made.identity, { enabled: () => true, requestedMode: 'edit', signal: ownerLife.signal,
      mountOrdinary: async seed => { const mounted = await mountThroughMainBoot(seed, ownerLife.signal, autoPublish); editor = mounted.fixture; return mounted.host; } });
    expect(own.kind).toBe('mounted');
    if (own.kind !== 'mounted') throw new Error('Owner did not mount');
    const viewLocation = liveTestLocation(made.href, origin), editLocation = liveTestLocation(made.href, origin);
    const viewScrub = vi.fn(viewLocation.history.replaceState), editScrub = vi.fn(editLocation.history.replaceState);
    const view = await openRecipientLiveHost({ enabled: () => true, requestedMode: 'view', signal: viewLife.signal,
      location: viewLocation.location, history: { replaceState: viewScrub }, fetchImpl: async (url, init) => {
        expect(viewScrub).toHaveBeenCalledExactlyOnceWith(null, '', '/editor.html?live=1'); expect(viewLocation.location.hash).toBe(''); return server.fetch(url, init);
      },
      mountOrdinary: async seed => { const mounted = await mountThroughMainBoot(seed, viewLife.signal, autoPublish); rendered = mounted.fixture; return mounted.host; } });
    const anon = await openRecipientLiveHost({ enabled: () => true, requestedMode: 'edit', signal: editLife.signal,
      location: editLocation.location, history: { replaceState: editScrub }, fetchImpl: async (url, init) => {
        expect(editScrub).toHaveBeenCalledExactlyOnceWith(null, '', '/editor.html?live=1'); expect(editLocation.location.hash).toBe('');
        const response = await server.fetch(url, init);
        if (init?.method === 'PUT') {
          guestPuts++; expect(response.status).toBe(200);
          if (dropGuestAck) { dropGuestAck = false; return new Response('not JSON', { status: 200 }); }
        }
        return response;
      },
      mountOrdinary: async seed => { const mounted = await mountThroughMainBoot(seed, editLife.signal, autoPublish); guest = mounted.fixture; return mounted.host; } });
    expect(view.kind).toBe('mounted'); expect(anon.kind).toBe('mounted');
    if (view.kind !== 'mounted' || anon.kind !== 'mounted') throw new Error('Recipients did not mount');
    expect([own.mode, view.mode, anon.mode]).toEqual(['edit', 'view', 'edit']);
    expect(new Set([editor.workspace.documentId(), rendered.workspace.documentId(), guest.workspace.documentId()]).size).toBe(3);
    expect([editor.workspace.documentId(), rendered.workspace.documentId(), guest.workspace.documentId()]).not.toContain(originalId);
    expect(rendered.field.readOnly).toBe(true);
    expect(view.session.setMode('edit')).toBe(false);
    expect([editor.title.value, rendered.title.value, guest.title.value]).toEqual(['', '', '']);
    expect(editor.savedCopies[0]?.title).toBe('');
    // Actual main-surface adapter: Rendered and session must agree on role;
    // the ordinary preview bookkeeping must still save refreshed local baseline.
    guest.setRendered(true, anon.session);
    await vi.waitFor(() => expect(guest.field.readOnly).toBe(true));
    const previewGeneration = guest.workspace.paneGeneration();
    editor.titleEditor.replaceRange(0, editor.title.value.length, '  ');
    editor.type('owner edit');
    if (autoPublish) {
      await vi.advanceTimersByTimeAsync(300 + LIVE_AUTOPUBLISH_MS);
      await vi.waitFor(() => expect(editor.notify).toHaveBeenLastCalledWith('unavailable'));
    } else expect(await own.session.save()).toBe(false);
    expect(editor.notify).toHaveBeenLastCalledWith('unavailable');
    expect(editor.field.value).toBe('owner edit');
    expect(editor.editor.canUndo).toBe(true);
    expect(await own.session.save()).toBe(false);
    expect(ownerPuts).toBe(1);
    await vi.waitFor(async () => { await own.session.poll(); expect(own.session.base().identity.revision).toBe(2); });
    expect(own.session.remoteDirty()).toBe(false);
    expect(await own.session.save()).toBe(true);
    expect(ownerPuts).toBe(1);
    await vi.waitFor(async () => { await view.session.poll(); expect(rendered.field.value).toBe('owner edit'); });
    await vi.waitFor(async () => { await anon.session.poll(); expect(guest.field.value).toBe('owner edit'); });
    // A remote baseline was loaded through normal editor, not a native undo record.
    expect(guest.editor.canUndo).toBe(false);
    expect(guest.title.value).toBe('  ');
    expect(rendered.title.value).toBe('  ');
    expect(guest.workspace.paneGeneration()).toBe(previewGeneration);
    expect(guest.afterBaseline).toHaveBeenCalledTimes(1);
    expect(guest.field.readOnly).toBe(true);
    await anon.session.poll();
    expect(guest.workspace.paneGeneration()).toBe(previewGeneration);
    expect(anon.session.base().content.title).toBe('  ');
    guest.setRendered(false, anon.session);
    await vi.waitFor(() => expect(guest.field.readOnly).toBe(false));
    await guest.saver.persist(); // normal local mirror save, never a remote publish by itself
    guest.type('anonymous edit');
    if (autoPublish) {
      await vi.advanceTimersByTimeAsync(300 + LIVE_AUTOPUBLISH_MS);
      await vi.waitFor(() => expect(guest.notify).toHaveBeenLastCalledWith('unavailable'));
    } else expect(await anon.session.save()).toBe(false);
    expect(guest.notify).toHaveBeenLastCalledWith('unavailable');
    expect(guest.field.value).toBe('anonymous edit');
    expect(guest.editor.canUndo).toBe(true);
    expect(await anon.session.save()).toBe(false);
    expect(guestPuts).toBe(1);
    await vi.waitFor(async () => { await anon.session.poll(); expect(anon.session.base().identity.revision).toBe(3); });
    expect(anon.session.remoteDirty()).toBe(false);
    expect(await anon.session.save()).toBe(true);
    expect(guestPuts).toBe(1);
    await vi.waitFor(async () => { await view.session.poll(); expect(rendered.field.value).toBe('anonymous edit'); });
    await vi.waitFor(async () => { await own.session.poll(); expect(own.session.pending()?.content.text).toBe('anonymous edit'); });
    expect(editor.field.value).toBe('owner edit'); // own saved undo remains available
    expect(editor.editor.canUndo).toBe(true);
    expect(await own.session.recoverAndAdopt()).toBe(true);
    expect(editor.recovered[0]?.text).toBe('owner edit');
    expect(editor.field.value).toBe('anonymous edit');

    const reviewed = await readOwnedLiveRevision(owner, anon.session.base().identity);
    guest.type('unsent before revoke');
    expect((await revokeOwnedLiveShare(owner, reviewed)).kind).toBe('revoked');
    await vi.waitFor(async () => { await anon.session.poll(); expect(guest.field.readOnly).toBe(true); });
    expect(guest.field.value).toBe('unsent before revoke');
    expect(await anon.session.save()).toBe(false);
    expect(await anon.session.keepLocalCopy()).toBe(true);
    expect(guest.recovered[0]).toMatchObject({ text: 'unsent before revoke', history: guest.editor.exportHistory() });
    expect(await openStoredDocument(client, unlocked, originalId)).toMatchObject({ revision: 1, content: { text: initial.content.text } });
    ownerLife.abort(); viewLife.abort(); editLife.abort();
    expect(editor.host.detach).toHaveBeenCalledTimes(1);
    expect(rendered.host.detach).toHaveBeenCalledTimes(1);
    expect(guest.host.detach).toHaveBeenCalledTimes(1);
  });

  it.each(['recipient-disable', 'recipient-route', 'legacy-owner-disable'] as const)('observed outer lifetime loss is terminal for %s but local recovery remains', async how => {
    const now = 1_700_000_000_000, server = accountTestServer({ now });
    server.deps.liveShare = new LiveShareStore(server.d1, server.r2, () => randomBytes(16).toString('hex'), TEST_LIVE_INCARNATION);
    const origin = 'https://typebridge.net', token = await testToken('user_a', now);
    const requests = vi.fn(server.fetch), client = new AccountClient(origin + '/api/v1', async () => token, requests);
    const unlocked = await setUpAccount(client), unsubscribe = vi.fn();
    const owner = { client, use: () => unlocked, unlocked, onChange: () => unsubscribe };
    const originalId = ID(98);
    await saveDocument(client, unlocked, originalId, 0, { title: initial.content.title, content: { text: initial.content.text, format: initial.content.format } });
    const made = await createOwnedLiveShare(owner, await readConfirmedOriginal(owner, originalId), '/editor.html', 'edit', now + 60_000);
    if (made.kind !== 'shared') throw new Error('Create did not succeed');
    const life = new AbortController(), route = liveTestLocation(made.href, origin);
    let enabled = true, fixture!: ReturnType<typeof setup>;
    const options = { enabled: () => enabled, requestedMode: 'edit' as const, signal: life.signal,
      mountOrdinary: async (seed: LiveHostSeed) => {
        const mounted = await mountThroughMainBoot(seed, life.signal);
        fixture = mounted.fixture; return mounted.host;
      } };
    const result = how === 'legacy-owner-disable' ? await openOwnerLiveHost(owner, made.identity, options) :
      await openRecipientLiveHost({ ...options, ...route, fetchImpl: requests });
    if (result.kind !== 'mounted') throw new Error('Not mounted');
    await vi.waitFor(() => expect(fixture.notify).toHaveBeenLastCalledWith('synced'));
    fixture.type('local unsent content');
    // Ordinary local pause is transient, not an outer capability loss.
    fixture.local.allowed = false; result.session.visibilityChanged();
    expect(fixture.notify).toHaveBeenLastCalledWith('paused');
    fixture.local.allowed = true;
    await result.session.poll();
    const before = requests.mock.calls.length;
    if (how === 'recipient-route') route.location.search = '';
    else enabled = false;
    result.session.visibilityChanged();
    expect(fixture.notify).toHaveBeenLastCalledWith('denied');
    expect(fixture.field.readOnly).toBe(true);
    expect(fixture.field.value).toBe('local unsent content');
    expect(fixture.editor.canUndo).toBe(true);
    expect(requests).toHaveBeenCalledTimes(before);
    // Restoring the feature/route cannot revive the transferred transport.
    enabled = true; if (how === 'recipient-route') route.location.search = '?live=1';
    result.session.visibilityChanged(); await result.session.poll();
    await vi.advanceTimersByTimeAsync(3 * LIVE_POLL_MS);
    expect(await result.session.save()).toBe(false);
    expect(await result.session.keepLocalCopy()).toBe(true);
    expect(fixture.recovered.at(-1)).toMatchObject({ text: 'local unsent content' });
    expect(requests).toHaveBeenCalledTimes(before);
    if (how === 'legacy-owner-disable') expect(unsubscribe).toHaveBeenCalledTimes(1);
    life.abort();
    expect(fixture.host.detach).toHaveBeenCalledTimes(1);
    expect(fixture.field.value).toBe('local unsent content');
  });

  it('active abort disposes transferred store immediately and does not apply an in-flight snapshot', async () => {
    const life = new AbortController(), delayed = deferred<LiveRead>(), dispose = vi.fn();
    let fixture!: ReturnType<typeof setup>, observed: AbortSignal | undefined;
    const read = vi.fn<LiveDocumentStore['read']>()
      .mockResolvedValueOnce({ kind: 'snapshot', snapshot: initial })
      .mockImplementation(signal => { observed = signal; return delayed.promise; });
    const store: LiveDocumentStore = { read, commit: vi.fn(), dispose };
    const result = await mountStore(store, { enabled: () => true, requestedMode: 'edit', signal: life.signal,
      mountOrdinary: async seed => { const mounted = await mountThroughMainBoot(seed, life.signal); fixture = mounted.fixture; return mounted.host; } });
    if (result.kind !== 'mounted') throw new Error('Not mounted');
    expect(read).toHaveBeenCalledTimes(2);
    fixture.type('draft still here');
    life.abort();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(observed?.aborted).toBe(true);
    expect(fixture.host.detach).toHaveBeenCalledTimes(1);
    delayed.resolve({ kind: 'snapshot', snapshot: future('late remote data') });
    await vi.advanceTimersByTimeAsync(3 * LIVE_POLL_MS);
    expect(fixture.field.value).toBe('draft still here');
    expect(fixture.editor.canUndo).toBe(true);
    await result.session.poll(); expect(await result.session.save()).toBe(false);
    result.detach(); expect(dispose).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('a View grant cannot mount writable, and a host that conflicts with the new mirror identity is rejected without replacing its text', async () => {
    const now = 1_700_000_000_000, server = accountTestServer({ now });
    server.deps.liveShare = new LiveShareStore(server.d1, server.r2, () => randomBytes(16).toString('hex'), TEST_LIVE_INCARNATION);
    const origin = 'https://typebridge.net', token = await testToken('user_a', now);
    const client = new AccountClient(origin + '/api/v1', async () => token, server.fetch);
    const unlocked = await setUpAccount(client), owner = { client, use: () => unlocked, unlocked }, originalId = ID(91);
    await saveDocument(client, unlocked, originalId, 0, { title: initial.content.title, content: { text: initial.content.text, format: initial.content.format } });
    const made = await createOwnedLiveShare(owner, await readConfirmedOriginal(owner, originalId), '/editor.html', 'view', now + 60_000);
    if (made.kind !== 'shared') throw new Error('Create did not succeed');
    const life = new AbortController();
    let mounted!: ReturnType<typeof setup>;
    const options = { enabled: () => true, requestedMode: 'edit' as const, signal: life.signal,
      ...liveTestLocation(made.href, origin), fetchImpl: server.fetch };
    const view = await openRecipientLiveHost({ ...options, mountOrdinary: async seed => {
      expect(seed.mode).toBe('view');
      mounted = setup(seed.mode, seed.snapshot, seed.draft.id); return mounted.host;
    } });
    expect(view.kind).toBe('mounted');
    if (view.kind !== 'mounted') throw new Error('View did not mount');
    expect(view.session.setMode('edit')).toBe(false);
    expect(mounted.field.readOnly).toBe(true);
    life.abort();

    const conflicting = setup('edit');
    conflicting.type('existing unsaved ordinary document');
    const wrong = await openRecipientLiveHost({ ...options, ...liveTestLocation(made.href, origin), signal: new AbortController().signal,
      mountOrdinary: async () => conflicting.host });
    expect(wrong).toEqual({ kind: 'editor_conflict' });
    expect(conflicting.field.value).toBe('existing unsaved ordinary document');
    expect(conflicting.host.detach).toHaveBeenCalledTimes(1);
  });

  it('ordinary/invalid/disabled boot never fetches or mounts a writable ordinary host', async () => {
    const origin = 'https://typebridge.net', fetchImpl = vi.fn(), mountOrdinary = vi.fn();
    const life = new AbortController();
    const options = { requestedMode: 'edit' as const, enabled: () => false, signal: life.signal, fetchImpl, mountOrdinary };
    expect(await openRecipientLiveHost({ ...options, ...liveTestLocation('/editor.html', origin) })).toEqual({ kind: 'ordinary' });
    expect(await openRecipientLiveHost({ ...options, ...liveTestLocation('/editor.html?live=1#live=bad', origin) })).toEqual({ kind: 'invalid' });
    expect(await openRecipientLiveHost({ ...options, ...liveTestLocation('/editor.html?live=1', origin) })).toEqual({ kind: 'missing' });
    const key = await generateKey();
    const { liveShareHref, newLiveToken } = await import('../account/live-share-link');
    const valid = await liveShareHref('/editor.html', initial.identity, newLiveToken(), key);
    expect(await openRecipientLiveHost({ ...options, ...liveTestLocation(valid, origin) })).toEqual({ kind: 'disabled' });
    expect(await openRecipientLiveHost({ ...options, enabled: () => true, location: new URL(valid, origin), history: { replaceState: () => { throw new Error('blocked'); } } })).toEqual({ kind: 'scrub_failed' });
    expect(await openRecipientLiveHost({ ...options, enabled: () => true, location: new URL(valid, origin), history: { replaceState: vi.fn() } })).toEqual({ kind: 'scrub_failed' });
    expect(fetchImpl).not.toHaveBeenCalled(); expect(mountOrdinary).not.toHaveBeenCalled();
  });
});

describe('recipient launcher with actual early HTML gate and ordinary host', () => {
  class Node extends EventTarget {
    textContent = ''; hidden = false; disabled = false; type = '';
    children: Node[] = []; parent?: Node;
    append(...nodes: Node[]) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); }
    click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
  }
  async function fixture(role: 'view' | 'edit') {
    let now = 1_700_000_000_000;
    const server = accountTestServer({ now: () => now });
    server.deps.liveShare = new LiveShareStore(server.d1, server.r2, () => randomBytes(16).toString('hex'), TEST_LIVE_INCARNATION);
    const origin = 'https://typebridge.net', token = await testToken('user_a', now);
    const client = new AccountClient(origin + '/api/v1', async () => token, server.fetch);
    const unlocked = await setUpAccount(client), owner = { client, use: () => unlocked, unlocked, onChange: () => () => undefined };
    const originalId = ID(91);
    await saveDocument(client, unlocked, originalId, 0, { title: 'T', content: { text: 'initial', format: 'markdown' } });
    const made = await createOwnedLiveShare(owner, await readConfirmedOriginal(owner, originalId), '/editor.html', role, now + 60_000);
    if (made.kind !== 'shared') throw new Error('Create failed');
    const windowFor = async (href = made.href, denyScrub: boolean | 'noop' = false, control?: { enabled: boolean; beforeFetch?: () => Promise<void> }) => {
      const { createRecipientLauncher } = await import('./live-recipient-launch');
      const { bootEditorEntry } = await import('./live-boot');
      const { readFileSync } = await import('node:fs');
      const { runInNewContext } = await import('node:vm');
      let location = new URL(href, origin);
      const root = { dataset: {} as Record<string, string> }, status = new Node(), close = new Node(), anchor = new Node();
      const nodes: Record<string, Node> = { 'live-boot-message': status, 'live-boot-close': close, 'live-boot-status': anchor };
      const policy: Node[] = [];
      const document = { documentElement: root, getElementById: (id: string) => nodes[id], createElement: () => new Node(), head: { append: (n: Node) => policy.push(n), querySelector: () => policy[0] } } as unknown as Document;
      const history = { replaceState: (_state: unknown, _unused: string, url: string) => { if (denyScrub === 'noop') return; if (denyScrub) throw new Error('blocked'); location = new URL(url, origin); } };
      const life = new AbortController();
      const ordinary = vi.fn(async () => undefined);
      let mounted: Awaited<ReturnType<typeof mountThroughMainBoot>> | undefined;
      const mount = vi.fn(async (seed: LiveHostSeed, signal: AbortSignal, consent: boolean) => {
        expect(consent).toBe(seed.mode === 'edit');
        mounted = await mountThroughMainBoot(seed, signal, false);
        return mounted.host;
      });
      const fetchImpl = vi.fn(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        expect(location.hash).toBe(''); expect(location.search).toBe('?live=1');
        expect(String(url)).toContain(origin + '/api/v1/live/'); expect(String(url)).not.toContain('#');
        expect(init?.credentials).toBe('omit'); expect(init?.referrerPolicy).toBe('no-referrer');
        await control?.beforeFetch?.();
        return server.fetch(url, init);
      });
      const launcher = createRecipientLauncher({ document, get location() { return location; }, enabled: () => control?.enabled ?? true, signal: life.signal,
        isolated: () => true, fetchImpl, mountOrdinary: mount });
      const captured: Parameters<typeof launcher>[0][] = [];
      const early = /<script>([\s\S]*?)<\/script>/.exec(readFileSync(new URL('../../editor.html', import.meta.url), 'utf8'))![1]!;
      runInNewContext(early.replace('const localRecipientLaunch = null;', 'const localRecipientLaunch = inject;'), {
        window: { get location() { return location; }, history }, document, URLSearchParams,
        inject: (parts: Parameters<typeof launcher>[0]) => { expect(location.hash).toBe(''); captured.push(parts); },
      });
      await bootEditorEntry({ location, history, root: root as unknown as HTMLElement, document, status: status as unknown as HTMLElement, close: close as unknown as HTMLElement, ordinary });
      const parts = captured.pop();
      const result = parts ? launcher(parts) : Promise.resolve(undefined);
      const buttons = () => anchor.children[0]?.children ?? [];
      return { result, buttons, status, root, ordinary, mount, fetchImpl, life, get mounted() { return mounted; } };
    };
    return { server, made, owner, client, unlocked, originalId, windowFor, expire: () => { now += 60_001; } };
  }

  it('two independently opened edit links offer View and explicit Edit; same ordinary editor syncs without private original writes', async () => {
    const f = await fixture('edit');
    const view = await f.windowFor(), editor = await f.windowFor();
    for (const w of [view, editor]) {
      await vi.waitFor(() => expect(w.buttons()).toHaveLength(3));
      expect(w.buttons()[0]?.textContent).toContain('memory only');
      expect(w.buttons()[1]?.textContent).toContain('plaintext local recovery');
      expect(w.mount).not.toHaveBeenCalled(); expect(w.ordinary).not.toHaveBeenCalled();
    }
    view.buttons()[0]!.click(); editor.buttons()[1]!.click();
    const a = await view.result, b = await editor.result;
    if (a?.kind !== 'mounted' || b?.kind !== 'mounted') throw new Error('Mount failed');
    expect(a.mode).toBe('view'); expect(b.mode).toBe('edit');
    expect(a.session.setMode('edit')).toBe(false);
    expect(view.mounted?.fixture.field.readOnly).toBe(true);
    editor.mounted!.fixture.type('new shared text');
    expect(await b.session.save()).toBe(true);
    await vi.waitFor(async () => { await a.session.poll(); expect(view.mounted?.fixture.field.value).toBe('new shared text'); });
    expect(await openStoredDocument(f.client, f.unlocked, f.originalId)).toMatchObject({ revision: 1, content: { text: 'initial' } });
    a.detach(); b.detach(); view.life.abort(); editor.life.abort();
  });

  it('View-only, revoke before mount, malformed, failed scrub and close never fall back to private editor', async () => {
    const f = await fixture('view');
    const view = await f.windowFor();
    await vi.waitFor(() => expect(view.buttons()).toHaveLength(2));
    expect(view.buttons().map(b => b.textContent).some(text => text.startsWith('Open Edit'))).toBe(false);
    expect(view.status.textContent).toContain('View only');
    const cancelled = await f.windowFor();
    await vi.waitFor(() => expect(cancelled.buttons()).toHaveLength(2));
    cancelled.buttons()[1]!.click();
    expect(await cancelled.result).toEqual({ kind: 'disabled' });
    expect(cancelled.mount).not.toHaveBeenCalled();
    const reviewed = await readOwnedLiveRevision(f.owner, f.made.identity);
    expect((await revokeOwnedLiveShare(f.owner, reviewed)).kind).toBe('revoked');
    view.buttons()[0]!.click();
    expect(await view.result).toEqual({ kind: 'denied' }); expect(view.mount).not.toHaveBeenCalled();
    const bad = await f.windowFor('/editor.html?live=1#live=bad');
    expect(await bad.result).toEqual({ kind: 'invalid' }); expect(bad.fetchImpl).not.toHaveBeenCalled();
    const scrub = await f.windowFor(f.made.href, true), noop = await f.windowFor(f.made.href, 'noop');
    for (const w of [scrub, noop]) { expect(await w.result).toBeUndefined(); expect(w.root.dataset.liveBoot).toBe('scrub_failed'); expect(w.fetchImpl).not.toHaveBeenCalled(); }
    for (const w of [view, cancelled, bad, scrub, noop]) { expect(w.ordinary).not.toHaveBeenCalled(); w.life.abort(); }
  });

  it('an Edit grant at cap, including a cap reached during consent, mounts memory-only View', async () => {
    const f = await fixture('edit');
    const delayed = await f.windowFor();
    await vi.waitFor(() => expect(delayed.buttons()).toHaveLength(3));
    const { consumeLiveLink } = await import('../account/live-share-link');
    const { liveTestLocation } = await import('../account/live-share-test-location');
    const { location, history } = liveTestLocation(f.made.href, 'https://typebridge.net');
    const route = consumeLiveLink(location, history); if (route.kind !== 'live') throw new Error('Fixture link');
    const cap = { ...f.made.identity, revision: 4096 };
    const row = f.server.d1.db.prepare('SELECT * FROM live_share_docs WHERE id=?').get(cap.id)!;
    const bytes = new TextEncoder().encode(JSON.stringify(await sealLiveDocument(await route.capability.importKey(), cap, { title: 'T', text: 'capped content', format: 'markdown' })));
    await f.server.r2.put(String(row.object_key), bytes);
    f.server.d1.db.prepare('UPDATE live_share_docs SET revision=?,size=? WHERE id=?').run(cap.revision, bytes.byteLength, cap.id);
    const fresh = await f.windowFor();
    await vi.waitFor(() => expect(fresh.buttons()).toHaveLength(2));
    expect(fresh.status.textContent).toContain('revision limit');
    fresh.buttons()[0]!.click();
    delayed.buttons()[1]!.click(); // explicit old Edit choice, re-read now sees cap
    for (const w of [fresh, delayed]) {
      const result = await w.result;
      if (result?.kind !== 'mounted') throw new Error('Capped view mount failed');
      expect(result.mode).toBe('view'); expect(result.session.revisionLimit()).toBe(true);
      expect(w.mounted?.fixture.state.db).toBeUndefined();
      expect(w.mounted?.fixture.field.readOnly).toBe(true);
      expect(w.mounted?.fixture.field.value).toBe('capped content');
      result.detach(); w.life.abort();
    }
  });

  it('expired, mismatched and interrupted preflight never mount or follow up with additional requests', async () => {
    const f = await fixture('edit');
    const mismatch = await f.windowFor(f.made.href.replace('.' + f.made.identity.generation + '.', '.' + ID(999) + '.'));
    expect(await mismatch.result).toEqual({ kind: 'denied' });
    expect(mismatch.mount).not.toHaveBeenCalled();
    const barrier = deferred<void>();
    const control = { enabled: true, beforeFetch: () => barrier.promise };
    const disabled = await f.windowFor(f.made.href, false, control);
    await vi.waitFor(() => expect(disabled.fetchImpl).toHaveBeenCalledTimes(1));
    control.enabled = false; barrier.resolve();
    expect(await disabled.result).toEqual({ kind: 'disabled' });
    expect(disabled.fetchImpl).toHaveBeenCalledTimes(1); expect(disabled.mount).not.toHaveBeenCalled();
    const barrier2 = deferred<void>();
    const cancelled = await f.windowFor(f.made.href, false, { enabled: true, beforeFetch: () => barrier2.promise });
    await vi.waitFor(() => expect(cancelled.fetchImpl).toHaveBeenCalledTimes(1));
    expect(cancelled.buttons()).toHaveLength(1); cancelled.buttons()[0]!.click();
    barrier2.resolve();
    expect(await cancelled.result).toEqual({ kind: 'disabled' });
    expect(cancelled.fetchImpl).toHaveBeenCalledTimes(1); expect(cancelled.mount).not.toHaveBeenCalled();
    f.expire();
    const expired = await f.windowFor();
    expect(await expired.result).toEqual({ kind: 'denied' }); expect(expired.mount).not.toHaveBeenCalled();
    for (const w of [mismatch, disabled, cancelled, expired]) { expect(w.ordinary).not.toHaveBeenCalled(); w.life.abort(); }
  });

});

describe('owner independent child launcher: actual account and ordinary host', () => {
  class Node extends EventTarget {
    textContent = ''; hidden = false; disabled = false; type = ''; value = ''; autocomplete = '';
    children: Node[] = []; parent?: Node; attributes = new Map<string, string>();
    constructor(readonly tag = 'div') { super(); }
    setAttribute(key: string, value: string) { this.attributes.set(key, value); }
    append(...nodes: Node[]) { for (const n of nodes) { n.remove(); n.parent = this; this.children.push(n); } }
    replaceChildren(...nodes: Node[]) { for (const n of this.children) n.parent = undefined; this.children = []; this.append(...nodes); }
    remove() { if (this.parent) { this.parent.children = this.parent.children.filter(n => n !== this); this.parent = undefined; } }
    querySelectorAll(tag: string): Node[] { return this.children.flatMap(n => [...(n.tag === tag ? [n] : []), ...n.querySelectorAll(tag)]); }
    click() { if (!this.disabled) this.dispatchEvent(new Event('click')); }
  }
  async function fixture() {
    const { Account } = await import('../account/account');
    const { createOwnerWindowLauncher } = await import('./live-owner-launch');
    const now = 1_700_000_000_000, server = accountTestServer({ now }), origin = 'https://typebridge.net';
    server.deps.liveShare = new LiveShareStore(server.d1, server.r2, () => randomBytes(16).toString('hex'), TEST_LIVE_INCARNATION);
    const token = await testToken('user_a', now), client = new AccountClient(origin + '/api/v1', async () => token, server.fetch);
    const unlocked = await setUpAccount(client), owner = { client, use: () => unlocked, unlocked, onChange: () => () => undefined };
    const originalId = ID(92);
    await saveDocument(client, unlocked, originalId, 0, { title: initial.content.title, content: { text: initial.content.text, format: initial.content.format } });
    const made = await createOwnedLiveShare(owner, await readConfirmedOriginal(owner, originalId), '/editor.html', 'view', now + 60_000);
    if (made.kind !== 'shared') throw new Error('Fixture share failed');
    const descriptor = { identity: made.identity, originalId, keyId: unlocked.keyId, mode: 'view' as const };
    const windowFor = (selection: import('./live-owner-descriptor').OwnerLaunchDescriptor, userToken = token, enabled = () => true) => {
      let signedIn = false;
      let signInHold: { entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | undefined;
      const requests: Request[] = [];
      let held: { remaining: number; entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | undefined;
      const account = new Account({ signIn: async () => {
        const hold = signInHold;
        if (hold) { hold.entered.resolve(); await hold.release.promise; }
        signedIn = true; return true;
      }, signOut: async () => { signedIn = false; },
        signedIn: () => signedIn, token: async () => signedIn ? userToken : null }, origin + '/api/v1', async (u, init) => {
        const request = new Request(u, init); requests.push(request);
        const response = await server.fetch(u, init);
        const pending = held;
        if (pending && request.url.endsWith('/account/keys') && --pending.remaining === 0) {
          held = undefined; pending.entered.resolve(); await pending.release.promise;
        }
        return response;
      });
      const root = new Node(), status = new Node(), fallback = new Node();
      const nodes: Record<string, Node> = { 'live-boot-status': root, 'live-boot-message': status, 'live-boot-close': fallback };
      const documentElement = { dataset: { liveBoot: 'missing' } as Record<string, string> };
      const document = { documentElement, getElementById: (id: string) => nodes[id], createElement: (tag: string) => new Node(tag) } as unknown as Document;
      const life = new AbortController();
      let ordinary: Awaited<ReturnType<typeof mountThroughMainBoot>> | undefined;
      const mount = vi.fn(async (seed: LiveHostSeed, signal: AbortSignal, consent: boolean) => {
        expect(consent).toBe(seed.mode === 'edit');
        ordinary = await mountThroughMainBoot(seed, signal, true); return ordinary.host;
      });
      const launcher = createOwnerWindowLauncher({ document, enabled, isolated: () => true, signal: life.signal, account: () => account, mountOrdinary: mount });
      const result = launcher(selection);
      const button = (text: string) => root.querySelectorAll('button').find(b => b.textContent === text);
      const click = async (text: string) => { await vi.waitFor(() => expect(button(text)?.disabled).toBe(false)); button(text)!.click(); };
      const login = async () => {
        await click('Sign in');
        await vi.waitFor(() => expect(button('Unlock with recovery code')?.disabled).toBe(false));
        const field = root.querySelectorAll('input')[0]!;
        field.value = unlocked.recoveryCode; await click('Unlock with recovery code');
        await vi.waitFor(() => expect(field.value).toBe(''));
        await vi.waitFor(() => expect(account.unlocked?.keyId).toBe(unlocked.keyId));
      };
      return { life, account, result, button, click, login, requests, mount, status, root, documentElement,
        holdSignIn() { const h = { entered: deferred<void>(), release: deferred<void>() }; signInHold = h; return h; }, holdKeyRead(remaining: number) { const h = { remaining, entered: deferred<void>(), release: deferred<void>() }; held = h; return h; }, get ordinary() { return ordinary; } };
    };
    return { server, owner, client, unlocked, originalId, made, descriptor, windowFor };
  }

  it('reveals only the verified owner sign-in prompt while pending, clearing the presentation marker on completion or abort', async () => {
    const f = await fixture(), completed = f.windowFor(f.descriptor), cancelled = f.windowFor(f.descriptor);
    expect(completed.documentElement.dataset.liveOwnerSignIn).toBeUndefined();
    const first = completed.holdSignIn();
    await completed.click('Sign in'); await first.entered.promise;
    expect(completed.documentElement.dataset.liveOwnerSignIn).toBe('1');
    expect(completed.mount).not.toHaveBeenCalled();
    first.release.resolve();
    await vi.waitFor(() => expect(completed.button('Unlock with recovery code')?.disabled).toBe(false));
    expect(completed.documentElement.dataset.liveOwnerSignIn).toBeUndefined();
    completed.life.abort();
    const second = cancelled.holdSignIn();
    await cancelled.click('Sign in'); await second.entered.promise;
    expect(cancelled.documentElement.dataset.liveOwnerSignIn).toBe('1');
    cancelled.life.abort();
    expect(cancelled.documentElement.dataset.liveOwnerSignIn).toBeUndefined();
    second.release.resolve();
    expect(await cancelled.result).toEqual({ kind: 'disabled' });
    expect(cancelled.mount).not.toHaveBeenCalled();
  });

  it('two owner windows authenticate separately, consent View/Edit, publish as owner and lock immediately without touching original', async () => {
    const f = await fixture(), view = f.windowFor(f.descriptor), edit = f.windowFor({ ...f.descriptor, mode: 'edit' });
    expect(view.account.unlocked).toBeNull(); expect(edit.account.unlocked).toBeNull();
    expect(view.requests).toEqual([]); expect(edit.requests).toEqual([]);
    await view.login(); await edit.login();
    expect(view.account.unlocked).not.toBe(edit.account.unlocked);
    expect(view.mount).not.toHaveBeenCalled(); expect(edit.mount).not.toHaveBeenCalled();
    await view.click('Open owner View (memory only)');
    await edit.click('Open owner Edit — allow plaintext local recovery and automatic publishing');
    const a = await view.result, b = await edit.result;
    if (a.kind !== 'mounted' || b.kind !== 'mounted') throw new Error('Owner mount failed');
    expect(a.mode).toBe('view'); expect(b.mode).toBe('edit');
    expect(view.ordinary!.fixture.workspace.documentId()).not.toBe(edit.ordinary!.fixture.workspace.documentId());
    expect(a.session.setMode('edit')).toBe(false);
    edit.ordinary!.fixture.type('owner text'); // guest link View does not restrict authenticated owner
    await vi.advanceTimersByTimeAsync(300 + LIVE_AUTOPUBLISH_MS);
    await vi.waitFor(() => expect(b.session.base().identity.revision).toBe(2));
    await vi.waitFor(async () => { await a.session.poll(); expect(view.ordinary!.fixture.field.value).toBe('owner text'); });
    edit.ordinary!.fixture.type('local unsent before lock');
    edit.account.lock();
    expect(edit.ordinary!.fixture.field.readOnly).toBe(true);
    expect(edit.ordinary!.fixture.field.value).toBe('local unsent before lock');
    expect(await b.session.save()).toBe(false);
    expect(await b.session.keepLocalCopy()).toBe(true);
    await edit.account.unlock('recovery-code', f.unlocked.recoveryCode); // fresh same account, new stamp
    const before = edit.requests.length;
    expect(await b.session.save()).toBe(false); await b.session.poll();
    expect(edit.requests).toHaveLength(before);
    expect(edit.ordinary!.fixture.field.readOnly).toBe(true);
    expect(await openStoredDocument(f.client, f.unlocked, f.originalId)).toMatchObject({ revision: 1, content: { text: initial.content.text } });
    a.detach(); b.detach(); view.life.abort(); edit.life.abort();
  });

  it.each([1, 2])('closing during held unlock key read %s cannot leave a late master key or issue live requests', async waitingOn => {
    const f = await fixture(), child = f.windowFor(f.descriptor);
    await child.click('Sign in');
    await vi.waitFor(() => expect(child.button('Unlock with recovery code')?.disabled).toBe(false));
    const held = child.holdKeyRead(waitingOn);
    child.root.querySelectorAll('input')[0]!.value = f.unlocked.recoveryCode;
    await child.click('Unlock with recovery code'); await held.entered.promise;
    if (waitingOn === 2) expect(child.account.unlocked?.keyId).toBe(f.unlocked.keyId); // key installed, refresh pending
    else expect(child.account.unlocked).toBeNull();
    await child.click('Close Live Share');
    expect(await child.result).toEqual({ kind: 'disabled' });
    expect(child.account.unlocked).toBeNull(); // while network response still withheld
    expect(child.mount).not.toHaveBeenCalled();
    held.release.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(child.account.unlocked).toBeNull());
    expect(child.requests.some(r => r.url.includes('/api/v1/live/'))).toBe(false);
    expect(child.mount).not.toHaveBeenCalled(); child.life.abort();
  });

  it('selected immutable original and epoch checked after independent account unlock; revoked or wrong copy never mounts', async () => {
    const f = await fixture();
    const wrong = f.windowFor({ ...f.descriptor, originalId: ID(999) });
    await wrong.login(); await wrong.click('Open owner View (memory only)');
    expect(await wrong.result).toEqual({ kind: 'denied' }); expect(wrong.mount).not.toHaveBeenCalled();
    const divergent = f.windowFor({ ...f.descriptor, identity: { ...f.descriptor.identity, commitId: ID(999) } });
    await divergent.login(); await divergent.click('Open owner View (memory only)');
    expect(await divergent.result).toEqual({ kind: 'denied' }); expect(divergent.mount).not.toHaveBeenCalled();
    const stale = f.windowFor(f.descriptor);
    await stale.login();
    const reviewed = await readOwnedLiveRevision(f.owner, f.made.identity);
    expect((await revokeOwnedLiveShare(f.owner, reviewed)).kind).toBe('revoked');
    await stale.click('Open owner View (memory only)');
    expect(await stale.result).toEqual({ kind: 'denied' }); expect(stale.mount).not.toHaveBeenCalled();
    wrong.life.abort(); divergent.life.abort(); stale.life.abort();
  });
});


describe('working-copy revision exhaustion keeps the ordinary local draft', () => {
  it('last accepted local edit reaches cap, ordinary history remains and no further publish retries occur', async () => {
    const near = future('nearly capped', 4095), f = setup('edit', near, 'cap-local', false, true);
    f.type('final accepted change');
    expect(await f.session.save()).toBe(true);
    expect(f.session.base().identity.revision).toBe(4096);
    expect(f.notify).toHaveBeenLastCalledWith('revision-limit');
    expect(f.field.readOnly).toBe(true); expect(f.editor.canUndo).toBe(true);
    expect(await f.session.save()).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.commit).toHaveBeenCalledOnce();
    expect(await f.session.keepLocalCopy()).toBe(true);
    expect(f.recovered[0]?.text).toBe('final accepted change');
    f.session.close();
  });
  it('remote cap while guest has dirty edits preserves them and allows explicit recover/load final accepted content', async () => {
    const near = future('nearly capped', 4095), f = setup('edit', near, 'cap-dirty', false, true);
    f.type('unsent guest edit');
    f.remote(future('last accepted by other participant', 4096));
    await f.session.poll();
    expect(f.notify).toHaveBeenLastCalledWith('revision-limit');
    expect(f.field.readOnly).toBe(true); expect(f.field.value).toBe('unsent guest edit');
    expect(f.session.pending()?.identity.revision).toBe(4096);
    expect(await f.session.save()).toBe(false);
    expect(await f.session.recoverAndAdopt()).toBe(true);
    expect(f.recovered[0]?.text).toBe('unsent guest edit');
    expect(f.field.value).toBe('last accepted by other participant'); expect(f.field.readOnly).toBe(true);
    expect(f.commit).not.toHaveBeenCalled(); f.session.close();
  });
});
