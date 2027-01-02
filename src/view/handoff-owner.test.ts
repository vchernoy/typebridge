import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandoffRequestMessage } from './handoff';
import { createHandoffOwner } from './handoff-owner';

const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
const OTHER = 'b1b2c3d4-e5f6-4789-a012-3456789abcde';
const request = { documentId: DOC, fromInstanceId: 'reader-1', requestId: 'req-1' };
const message: HandoffRequestMessage = { v: 1, type: 'handoff-request', fromWindowId: '', at: 1, ...request };
const snapshot = { text: 'private text', title: 'Title', dirty: true, private: false, revision: 1 };

/** A clean owner; `steps` lists what it did, in order. `during` runs while a step is awaited. */
function setup(initial: Partial<{ dirty: boolean; autosaveOn: boolean; saveFailed: boolean; isOwner: boolean }> = {}) {
  const steps: string[] = [];
  const page = {
    documentId: DOC, isOwner: true, composing: false, transitioning: false, saving: false,
    saveFailed: false, dirty: false, autosaveOn: true, ...initial,
  };
  const during: { save?: () => void; flush?: () => void; release?: () => void } = {};
  let parkedDocument = '';
  const owner = createHandoffOwner({
    instanceId: 'owner-1',
    getDocumentId: () => page.documentId,
    isOwner: () => page.isOwner,
    isComposing: () => page.composing,
    isTransitioning: () => page.transitioning,
    isSaving: () => page.saving,
    saveSettled: async () => { steps.push('wait'); page.saving = false; during.save?.(); },
    saveFailed: () => page.saveFailed,
    isDirty: () => page.dirty,
    autosaveOn: () => page.autosaveOn,
    flushSave: async () => { steps.push('flush'); page.dirty = false; during.flush?.(); },
    captureSnapshot: () => { steps.push('capture'); return snapshot; },
    beginParkFreeze: () => { steps.push('freeze'); },
    finishParkRelease: async () => { steps.push('release'); during.release?.(); },
    channel: { post: posted => { steps.push(posted.type === 'handoff-refused' ? `refused ${posted.reason}` : posted.type); } },
    parked: {
      documentId: () => parkedDocument,
      begin: (requestId, documentId) => { parkedDocument = documentId; steps.push(`park ${requestId}`); },
      confirm: (requestId, ok) => { steps.push(`confirm ${requestId} ${ok}`); },
    },
  });
  return { owner, page, steps, during };
}
const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0); };

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('window', {}); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('a window of the same tab asks', () => {
  it('freezes before it takes the snapshot, and parks once the lock is released', async () => {
    const { owner, steps } = setup({ dirty: true, autosaveOn: false });
    await expect(owner.yieldToWindow(request)).resolves.toEqual({ status: 'released', snapshot });
    expect(steps).toEqual(['freeze', 'capture', 'release', 'park req-1']);
  });

  it('saves first while Autosave is on, and then sends no snapshot', async () => {
    const { owner, steps } = setup({ dirty: true });
    await expect(owner.yieldToWindow(request)).resolves.toEqual({ status: 'released', snapshot: undefined });
    expect(steps).toEqual(['flush', 'freeze', 'release', 'park req-1']);
  });

  it('lets a running save finish first, and checks everything again (#501)', async () => {
    const { owner, page, steps } = setup();
    page.saving = true;
    await expect(owner.yieldToWindow(request)).resolves.toMatchObject({ status: 'released' });
    expect(steps).toEqual(['wait', 'freeze', 'release', 'park req-1']);
    expect(vi.getTimerCount()).toBe(0);

    const composing = setup();
    composing.page.saving = true;
    composing.during.save = () => { composing.page.composing = true; };
    await expect(composing.owner.yieldToWindow(request)).resolves.toEqual({ status: 'refused', reason: 'ime' });
    expect(composing.steps).toEqual(['wait']);
  });

  it('hands unsaved text over when that save failed', async () => {
    const { owner, page, during } = setup({ dirty: true });
    during.flush = () => { page.dirty = true; page.saveFailed = true; };
    await expect(owner.yieldToWindow(request)).resolves.toEqual({ status: 'released', snapshot });
  });

  it.each([
    ['another document is shown', { documentId: OTHER }, 'busy'],
    ['this window lost editing', { isOwner: false }, 'busy'],
    ['a document switch runs', { transitioning: true }, 'busy'],
    ['a composition runs', { composing: true }, 'ime'],
  ] as const)('refuses without a trace when %s, before and after the save', async (_name, change, reason) => {
    const before = setup({ dirty: true });
    Object.assign(before.page, change);
    await expect(before.owner.yieldToWindow(request)).resolves.toEqual({ status: 'refused', reason });
    expect(before.steps).toEqual([]);

    const after = setup({ dirty: true });
    after.during.flush = () => { Object.assign(after.page, change); };
    await expect(after.owner.yieldToWindow(request)).resolves.toEqual({ status: 'refused', reason });
    expect(after.steps).toEqual(['flush']);
  });

  it('takes editing back at once when the requester gives up while the lock is being released', async () => {
    const { owner, steps, during } = setup();
    during.release = () => { owner.complete('req-other', false); owner.complete('req-1', false); };
    await expect(owner.yieldToWindow(request)).resolves.toEqual({ status: 'refused', reason: 'busy' });
    // The yield is parked first, so that confirming it with false recovers editing.
    expect(steps.slice(-2)).toEqual(['park req-1', 'confirm req-1 false']);
  });

  it('is not cancelled by another request, nor by a success', async () => {
    const { owner, during } = setup({ dirty: true });
    during.flush = () => { owner.complete('req-other', false); owner.complete('req-1', true); };
    await expect(owner.yieldToWindow(request)).resolves.toMatchObject({ status: 'released' });
  });
});

describe('another tab asks', () => {
  it('gets a message without text once the lock is released', async () => {
    const { owner, steps } = setup({ dirty: true });
    owner.onRequest(message);
    await settle();
    expect(steps).toEqual(['flush', 'freeze', 'release', 'park req-1', 'handoff-released']);
  });

  it.each([
    ['private text', { dirty: true, autosaveOn: false }, 'cross-tab-private'],
    ['text that could not be saved', { dirty: true, saveFailed: true }, 'save-failed'],
  ] as const)('is refused %s, which stays here', async (_name, state, reason) => {
    const { owner, steps } = setup(state);
    owner.onRequest(message);
    await settle();
    expect(steps).toEqual([`refused ${reason}`]);
  });

  it('is refused text typed after the save', async () => {
    const { owner, page, steps, during } = setup({ dirty: true });
    during.flush = () => { page.dirty = true; };
    owner.onRequest(message);
    await settle();
    expect(steps).toEqual(['flush', 'refused saving']);
  });

  it('gets no answer from a window that is not the owner, or that sent the request', async () => {
    const { owner, page, steps } = setup();
    owner.onRequest({ ...message, fromInstanceId: 'owner-1' });
    owner.onRequest({ ...message, documentId: OTHER });
    page.isOwner = false;
    owner.onRequest(message);
    await settle();
    expect(steps).toEqual([]);
  });
});

it('a window told to ignore requests is found by nobody', async () => {
  const { owner, steps } = setup();
  expect(owner.ownsDocument(DOC)).toBe(true);
  expect(owner.ownsDocument(OTHER)).toBe(false);
  vi.stubGlobal('window', { __typebridgeIgnoreHandoffRequests: true });
  expect(owner.ownsDocument(DOC)).toBe(false);
  owner.onRequest(message);
  await settle();
  expect(steps).toEqual([]);
});

describe('another tab reports how its takeover ended', () => {
  const report = (documentId: string, ok: boolean) =>
    ({ v: 1, type: 'handoff-complete', documentId, requestId: 'req-1', ok, at: 2 }) as const;

  it('counts a success only for the parked document', async () => {
    const { owner, steps } = setup();
    await owner.yieldToWindow(request);
    steps.length = 0;
    owner.onComplete(report(OTHER, true));
    expect(steps).toEqual([]);
    owner.onComplete(report(DOC, true));
    expect(steps).toEqual(['confirm req-1 true']);
  });

  it('lets it give up before anything is parked (#603)', async () => {
    const { owner, steps, during } = setup({ dirty: true });
    during.flush = () => { owner.onComplete(report(DOC, false)); };
    owner.onRequest(message);
    await settle();
    expect(steps).toEqual(['flush', 'confirm req-1 false', 'refused busy']);
  });
});
