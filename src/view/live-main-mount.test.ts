import { describe, expect, it, vi } from 'vitest';
import { createMainLiveMountGate } from './live-main-mount';
import { initializeLiveMirror, releaseLiveMirror } from './live-mirror-boot';
import { createEditorState } from './editor-state';
import { createSinglePaneWorkspace } from './workspace';
import { chooseBootDocument } from './boot';
import type { LiveHostSeed, OrdinaryLiveHost } from './live-document-host';
import type { StoredDraft } from '../editor/indexeddb';

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const identity = { id: 'a'.repeat(32), generation: 'b'.repeat(32), commitId: 'c'.repeat(32), epoch: 1, revision: 1 };
const content = { title: 'Shared', text: 'shared content', format: 'markdown' } as const;
const seed = (mode: 'view' | 'edit' = 'edit'): LiveHostSeed => ({ mode, snapshot: { identity: { ...identity }, role: 'edit', content }, draft: { id: ID, revision: 0, updatedAt: 1, ...content } });
const signal = () => new AbortController().signal;
const element = () => ({ dataset: {} }) as HTMLElement;
const newWorkspace = () => createSinglePaneWorkspace({ root: element(), paneSurface: element() });

describe('one-shot internal main mount lease, no ordinary fallback', () => {
  it('requires explicit writable consent, isolated scrubbed route, fresh matching seed; no loader otherwise', async () => {
    const gate = createMainLiveMountGate(), loadMain = vi.fn(async () => {});
    const opts = { seed: seed(), enabled: () => true, isolated: () => true, signal: signal(), allowLocalMirror: false, loadMain };
    await expect(gate.mount(opts)).rejects.toThrow('Live host not available');
    await expect(gate.mount({ ...opts, allowLocalMirror: true, isolated: () => false })).rejects.toThrow();
    await expect(gate.mount({ ...opts, allowLocalMirror: true, seed: { ...seed(), draft: { ...seed().draft, id: OTHER, text: 'different' } } })).rejects.toThrow();
    expect(loadMain).not.toHaveBeenCalled();
    expect(gate.claim(false)).toEqual({ kind: 'ordinary' });
  });

  it('claims exactly once and strips untrusted extras from both snapshot and local draft', async () => {
    const gate = createMainLiveMountGate(), host = { detach: vi.fn() } as unknown as OrdinaryLiveHost;
    const incoming = seed();
    Object.assign(incoming.draft, { token: 'secret token', originalId: OTHER });
    Object.assign(incoming.snapshot.identity, { key: 'secret key' });
    const opts = { seed: incoming, enabled: () => true, isolated: () => true, signal: signal(), allowLocalMirror: true,
      loadMain: async () => {
        const claim = gate.claim(true);
        expect(claim.kind).toBe('live');
        if (claim.kind !== 'live') throw new Error('Missing lease');
        expect(JSON.stringify(claim.lease.seed)).not.toContain('secret');
        expect(claim.lease.seed.draft.id).toBe(ID);
        expect(gate.claim(true)).toEqual({ kind: 'blocked' });
        claim.lease.complete(host);
      } };
    expect(await gate.mount(opts)).toBe(host);
    await expect(gate.mount(opts)).rejects.toThrow();
    expect(host.detach).not.toHaveBeenCalled();
  });

  it('cancel before delayed main import leaves a fail-closed tombstone', async () => {
    const gate = createMainLiveMountGate(), controller = new AbortController();
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    const entering = gate.mount({ seed: seed('view'), enabled: () => true, isolated: () => true, signal: controller.signal, allowLocalMirror: false,
      loadMain: async () => { await delayed; expect(gate.claim(true)).toEqual({ kind: 'blocked' }); } });
    const refused = expect(entering).rejects.toThrow('Live host not available');
    controller.abort(); release();
    await refused;
    expect(gate.claim(false)).toEqual({ kind: 'blocked' });
  });

  it('unseeded direct live main import cannot become ordinary even if called twice', () => {
    const gate = createMainLiveMountGate();
    expect(gate.claim(true)).toEqual({ kind: 'blocked' });
    expect(gate.claim(false)).toEqual({ kind: 'blocked' });
  });
});

function bootSetup() {
  const state = createEditorState(), workspace = newWorkspace();
  const db = { close: vi.fn() } as unknown as IDBDatabase;
  const ownershipRelease = vi.fn(async () => {});
  const ownership = { documentId: ID, release: ownershipRelease } as never;
  let active = true, privateMode = false;
  const deps = {
    active: () => active, privateNow: () => privateMode, openDatabase: vi.fn(async () => db),
    get: vi.fn(async (boundDb: IDBDatabase, id: string): Promise<StoredDraft | undefined> => { expect(boundDb).toBe(db); expect(id).toBe(ID); return undefined; }),
    acquire: vi.fn(async () => ({ ownership, block: '' as const, generation: 0 })),
    install: vi.fn(() => { state.ownership = ownership; }),
    show: vi.fn(() => { workspace.setDocumentId(state.active.id); workspace.setDirty(false); }),
    persist: vi.fn(async () => { state.active.revision++; workspace.setDirty(false); return { saved: true, conflict: false }; }),
    workspace,
  };
  return { state, deps, db, ownership, ownershipRelease, setActive: (v: boolean) => { active = v; }, setPrivate: (v: boolean) => { privateMode = v; } };
}

describe('actual main forced-mirror boot helper', () => {
  it('View only loads exact seed in memory; no database, ownership, save, ordinary selection or listing', async () => {
    const f = bootSetup();
    await initializeLiveMirror(f.state, seed('view'), f.deps);
    expect(f.state.active).toEqual(seed('view').draft);
    expect(f.deps.workspace.documentId()).toBe(ID);
    expect(f.deps.openDatabase).not.toHaveBeenCalled();
    expect(f.deps.acquire).not.toHaveBeenCalled();
    expect(f.deps.persist).not.toHaveBeenCalled();
  });

  it('Edit fences a fresh local id and commits baseline through supplied ordinary saver before it resolves', async () => {
    const f = bootSetup();
    await initializeLiveMirror(f.state, seed(), f.deps);
    expect(f.state.active).toMatchObject({ id: ID, revision: 1, localLiveMirror: true, ...content });
    expect(f.deps.get.mock.calls.map(call => call[1])).toEqual([ID, ID]);
    expect(f.deps.acquire).toHaveBeenCalledExactlyOnceWith(ID);
    expect(f.deps.persist).toHaveBeenCalledTimes(1);
    expect(f.deps.workspace.dirty()).toBe(false);
  });

  it('refuses existing same local identity, private mode, and storage or persistence failure without ordinary fallback', async () => {
    const collision = bootSetup();
    collision.deps.get.mockResolvedValueOnce({ ...seed().draft, text: 'private unrelated content' });
    await expect(initializeLiveMirror(collision.state, seed(), collision.deps)).rejects.toThrow();
    expect(collision.deps.show).not.toHaveBeenCalled(); expect(collision.deps.persist).not.toHaveBeenCalled();
    const privateCase = bootSetup(); privateCase.setPrivate(true);
    await expect(initializeLiveMirror(privateCase.state, seed(), privateCase.deps)).rejects.toThrow();
    expect(privateCase.deps.openDatabase).not.toHaveBeenCalled();
    const absent = bootSetup(); absent.deps.openDatabase.mockRejectedValueOnce(new Error('blocked'));
    await expect(initializeLiveMirror(absent.state, seed(), absent.deps)).rejects.toThrow();
    expect(absent.deps.show).not.toHaveBeenCalled();
    const failed = bootSetup(); failed.deps.persist.mockResolvedValueOnce({ saved: false, conflict: false });
    await expect(initializeLiveMirror(failed.state, seed(), failed.deps)).rejects.toThrow();
    expect(failed.state.db).toBeUndefined(); expect(failed.state.ownership).toBeUndefined();
  });

  it('abort during ownership acquisition releases the captured fresh ownership and never mounts', async () => {
    const f = bootSetup();
    f.deps.acquire.mockImplementationOnce(async () => { f.setActive(false); return { ownership: f.ownership, block: '', generation: 0 }; });
    await expect(initializeLiveMirror(f.state, seed(), f.deps)).rejects.toThrow();
    expect(f.deps.show).not.toHaveBeenCalled(); expect(f.deps.persist).not.toHaveBeenCalled();
    expect(f.ownershipRelease).toHaveBeenCalledTimes(1);
    expect(f.db.close).toHaveBeenCalledTimes(1);
  });

  it('ordinary boot never selects a local mirror implicitly; deliberate ordinary selection still works', () => {
    const mirror = { ...seed().draft, localLiveMirror: true as const, revision: 1 };
    const original = { ...mirror, id: OTHER, localLiveMirror: undefined, text: 'ordinary private original' };
    const base = { drafts: [mirror, original], selected: null, pending: undefined, hostWindow: false, allocateNew: () => original, fallback: original };
    expect(chooseBootDocument(base).chosen.id).toBe(OTHER);
    expect(chooseBootDocument({ ...base, selected: ID }).chosen.id).toBe(ID);
    expect(chooseBootDocument({ ...base, drafts: [mirror] }).chosen.id).toBe(OTHER);
  });
});


describe('actual main mirror detach resource cleanup', () => {
  it('joins in-flight ordinary save, attempts local preservation and drain, releases fence then closes DB, keeps failed dirty text', async () => {
    const f = bootSetup();
    await initializeLiveMirror(f.state, seed(), f.deps);
    f.state.active.text = 'unsent local change';
    f.deps.workspace.setDirty(true);
    const order: string[] = [];
    let settle!: (result: { saved: boolean; conflict: boolean }) => void;
    const pendingSave = new Promise<{ saved: boolean; conflict: boolean }>(resolve => { settle = resolve; });
    f.ownershipRelease.mockImplementation(async () => { order.push('release'); });
    vi.mocked(f.db.close).mockImplementation(() => { order.push('close'); });
    const work = releaseLiveMirror(f.state, {
      cancel: () => { order.push('cancel'); },
      inFlight: () => pendingSave,
      preserve: async () => { order.push('preserve'); throw new Error('local save unavailable'); },
      drain: async () => { order.push('drain'); },
    });
    expect(order).toEqual(['cancel']);
    expect(f.ownershipRelease).not.toHaveBeenCalled();
    settle({ saved: false, conflict: false });
    await work;
    expect(order).toEqual(['cancel', 'preserve', 'drain', 'cancel', 'release', 'close']);
    expect(f.state.active.text).toBe('unsent local change');
    expect(f.deps.workspace.dirty()).toBe(true);
    expect(f.state.ownership).toBeUndefined();
    expect(f.state.db).toBeUndefined();
  });

  it('boot failure awaits ownership release before closing its database', async () => {
    const f = bootSetup(), order: string[] = [];
    f.deps.persist.mockResolvedValueOnce({ saved: false, conflict: false });
    let release!: () => void, entered!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
    f.ownershipRelease.mockImplementationOnce(async () => { order.push('release'); entered(); await hold; });
    vi.mocked(f.db.close).mockImplementationOnce(() => { order.push('close'); });
    const result = expect(initializeLiveMirror(f.state, seed(), f.deps)).rejects.toThrow('Live mirror boot unavailable');
    await enteredPromise;
    expect(order).toEqual(['release']);
    release(); await result;
    expect(order).toEqual(['release', 'close']);
  });
});
