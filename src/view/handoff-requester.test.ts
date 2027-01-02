import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HANDOFF_YIELD_TIMEOUT_MS, handoffRefuseGuidance, type FocusHandoffHooks, type HandoffRefuseReason, type SameOriginYieldResult } from './handoff';
import { createPendingHandoff } from './handoff-pending';
import { createHandoffRequester } from './handoff-requester';
import { createHandoffSelection } from './handoff-selection';
import type { EditBlock } from './ownership';

const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
const OTHER = 'b1b2c3d4-e5f6-4789-a012-3456789abcde';
const FRAME_MS = 16;
const typed = (text: string) => ({ initialBuffer: [{ kind: 'paste' as const, text }] });

type Peer = { answer: () => Promise<SameOriginYieldResult>; told: ReturnType<typeof vi.fn<(requestId: string, ok: boolean) => void>> };

/** A read-only window; `peer` is the editing window of the same tab, if there is one. */
function setup(answer?: () => Promise<SameOriginYieldResult>) {
  const peer: Peer = { answer: answer ?? (() => Promise.reject(new Error('no peer'))), told: vi.fn() };
  const hooks: FocusHandoffHooks = {
    __typebridgeOwnsDocument: documentId => !!answer && documentId === DOC,
    __typebridgeYieldForHandoff: () => peer.answer(),
    __typebridgeHandoffComplete: peer.told,
  };
  vi.stubGlobal('window', { parent: { frames: { length: 1, 0: hooks } } });

  const field = {
    value: 'Shared text', selectionStart: 11, selectionEnd: 11, readOnly: true, disabled: false,
    setRangeText(text: string, start: number, end: number) {
      field.value = field.value.slice(0, start) + text + field.value.slice(end);
      field.selectionStart = field.selectionEnd = start + text.length;
    },
    dispatchEvent: () => true,
  };
  const page = { documentId: DOC, viewMode: false, block: 'busy' as EditBlock, dirty: false };
  const posted: object[] = [];
  const confirmDiscard = vi.fn(async () => true);
  const takeOver = vi.fn<(input: object) => Promise<boolean>>(async () => true);
  const announced: string[] = [];
  const showEditHere = vi.fn<(reason: HandoffRefuseReason) => void>();
  const hideEditHere = vi.fn();
  const pending = createPendingHandoff();
  const requester = createHandoffRequester({
    field: field as unknown as HTMLTextAreaElement,
    windowId: 'beta',
    instanceId: 'reader-1',
    getDocumentId: () => page.documentId,
    isViewMode: () => page.viewMode,
    editBlock: () => page.block,
    isDirty: () => page.dirty,
    confirmDiscardDirtyForHandoff: confirmDiscard,
    takeOver,
    announce: text => { announced.push(text); },
    showEditHere,
    hideEditHere,
    channel: { post: message => { posted.push(message); } },
    pending,
    selection: createHandoffSelection(field as unknown as HTMLTextAreaElement),
  });
  /** Another tab answers the request in flight. */
  const released = (changes: object = {}) => {
    requester.onAnswer({ v: 1, type: 'handoff-released', at: 1, toInstanceId: 'reader-1', ...pending.target(), ...changes });
  };
  const refused = (reason: HandoffRefuseReason) => {
    requester.onAnswer({ v: 1, type: 'handoff-refused', at: 1, toInstanceId: 'reader-1', reason, ...pending.target() });
  };
  const completed = () => posted.filter(message => 'ok' in message);
  return { requester, pending, peer, page, field, posted, completed, confirmDiscard, takeOver, announced, showEditHere, hideEditHere, released, refused };
}
const turns = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0); };
const nextFrame = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(FRAME_MS); };
/** Makes `step` wait until the returned function is called. */
function hold<Result>(step: { mockImplementation: (next: () => Promise<Result>) => unknown }) {
  let release: (result: Result) => void = () => undefined;
  step.mockImplementation(() => new Promise<Result>(resolve => { release = resolve; }));
  return async (result: Result) => { release(result); await turns(); };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, FRAME_MS));
  vi.stubGlobal('InputEvent', class extends Event {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('an owner in this tab', () => {
  it('yields its unsaved text, and is told of the success before the held input is applied', async () => {
    const snapshot = { text: 'Owner text', title: 'Title', dirty: true, private: false, revision: 1 };
    const { requester, pending, peer, field, posted, takeOver, announced, hideEditHere } = setup(async () => ({ status: 'released', snapshot }));
    const textWhenTold: string[] = [];
    peer.told.mockImplementation(() => { textWhenTold.push(field.value); });
    void requester.start(typed('!'));
    const { requestId } = pending.target();
    await turns();
    pending.hold({ kind: 'paste', text: '?' });
    await nextFrame();
    expect(takeOver).toHaveBeenCalledExactlyOnceWith({
      documentId: DOC, snapshot, selectionStart: 11, selectionEnd: 11, fromText: 'Shared text', steal: false,
    });
    expect(peer.told).toHaveBeenCalledExactlyOnceWith(requestId, true);
    expect(posted).toEqual([{ type: 'handoff-complete', documentId: DOC, requestId, ok: true }]);
    expect(textWhenTold).toEqual(['Shared text']);
    expect(field.value).toBe('Shared text!?');
    expect(pending.active()).toBe(false);
    expect(hideEditHere).toHaveBeenCalledTimes(2);
    expect(announced).toEqual(['You can edit this document in this window now.']);
  });

  it('refuses: says why, and that typing was lost only when there was some', async () => {
    for (const options of [typed('!'), {}]) {
      const { requester, pending, announced, takeOver, posted } = setup(async () => ({ status: 'refused', reason: 'ime' }));
      await requester.start(options);
      expect(announced).toEqual([
        handoffRefuseGuidance('ime'),
        ...('initialBuffer' in options ? ['Your typing was not applied.'] : []),
      ]);
      expect(pending.active()).toBe(false);
      expect(takeOver).not.toHaveBeenCalled();
      expect(posted).toEqual([]);
    }
  });

  it('that answers too late is told that nobody takes over', async () => {
    let answer: (result: SameOriginYieldResult) => void = () => undefined;
    const { requester, pending, peer, posted, completed, takeOver } = setup(() => new Promise(resolve => { answer = resolve; }));
    void requester.start();
    const { requestId } = pending.target();
    await vi.advanceTimersByTimeAsync(HANDOFF_YIELD_TIMEOUT_MS);
    expect(posted).toMatchObject([{ type: 'handoff-request', requestId }]);
    answer({ status: 'released' });
    await nextFrame();
    expect(peer.told).toHaveBeenCalledExactlyOnceWith(requestId, false);
    expect(completed()).toEqual([{ type: 'handoff-complete', documentId: DOC, requestId, ok: false }]);
    expect(takeOver).not.toHaveBeenCalled();
    expect(pending.active()).toBe(true);
  });
});

describe('an owner in another tab', () => {
  it('is asked when this tab has none, and releases without text', async () => {
    const { requester, pending, peer, posted, takeOver, released } = setup();
    await requester.start();
    const { requestId } = pending.target();
    expect(posted).toEqual([{ type: 'handoff-request', documentId: DOC, fromWindowId: 'beta', fromInstanceId: 'reader-1', requestId }]);
    released();
    await nextFrame();
    expect(takeOver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ documentId: DOC, snapshot: undefined, steal: false }));
    expect(posted.at(-1)).toEqual({ type: 'handoff-complete', documentId: DOC, requestId, ok: true });
    expect(peer.told).not.toHaveBeenCalled();
  });

  it.each([
    ['another request', { requestId: 'req-other' }],
    ['another document', { documentId: OTHER }],
    ['another window', { toInstanceId: 'reader-2' }],
  ])('is ignored when it answers %s', async (_name, changes) => {
    const { requester, pending, takeOver, released } = setup();
    await requester.start();
    released(changes);
    await nextFrame();
    expect(takeOver).not.toHaveBeenCalled();
    expect(pending.active()).toBe(true);
  });

  it('that never answers is not overruled: the person is offered Edit here', async () => {
    const { requester, pending, showEditHere, takeOver } = setup();
    await requester.start(typed('!'));
    await vi.advanceTimersByTimeAsync(HANDOFF_YIELD_TIMEOUT_MS);
    expect(showEditHere).toHaveBeenCalledExactlyOnceWith('unresponsive');
    expect(takeOver).not.toHaveBeenCalled();
    expect(pending.active()).toBe(true);
  });

  it('that refuses ends the request, and the typing is lost', async () => {
    const { requester, pending, announced, refused } = setup();
    await requester.start(typed('!'));
    refused('saving');
    expect(announced).toEqual([handoffRefuseGuidance('saving'), 'Your typing was not applied.']);
    expect(pending.active()).toBe(false);
  });
});

describe('Edit here', () => {
  it.each(['private', 'cross-tab-private'] as const)('goes on with the same request and its input after "%s"', async reason => {
    const { requester, pending, field, peer, posted, takeOver, showEditHere, refused } = setup();
    await requester.start(typed('1'));
    const { requestId } = pending.target();
    refused(reason);
    expect(showEditHere).toHaveBeenCalledExactlyOnceWith(reason);
    pending.hold({ kind: 'paste', text: '2' });
    await requester.start();
    expect(takeOver).not.toHaveBeenCalled();

    void requester.start({ steal: true });
    await nextFrame();
    expect(takeOver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ steal: true, snapshot: undefined }));
    expect(posted.at(-1)).toMatchObject({ requestId, ok: true });
    expect(peer.told).not.toHaveBeenCalled();
    expect(field.value).toBe('Shared text12');
  });

  it('is offered by this tab too, and steals at once without a request', async () => {
    const offered = setup(async () => ({ status: 'refused', reason: 'private' }));
    await offered.requester.start();
    expect(offered.showEditHere).toHaveBeenCalledExactlyOnceWith('private');

    const { requester, peer, posted, takeOver } = setup(async () => ({ status: 'released' }));
    void requester.start({ steal: true });
    await nextFrame();
    expect(takeOver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ steal: true }));
    expect(posted).toMatchObject([{ type: 'handoff-complete', ok: true }]);
    expect(peer.told).not.toHaveBeenCalled();
  });

  it('does not steal a document that is no longer shown', async () => {
    const { requester, page, takeOver, refused } = setup();
    await requester.start();
    refused('private');
    page.documentId = OTHER;
    await requester.start({ steal: true });
    await nextFrame();
    expect(takeOver).not.toHaveBeenCalled();
  });
});

describe('when things change during the takeover', () => {
  it('uses the selection of the moment it starts, and waits for no other answer', async () => {
    const { requester, field, takeOver, showEditHere, released } = setup();
    const finish = hold(takeOver);
    await requester.start();
    released();
    Object.assign(field, { selectionStart: 2, selectionEnd: 5 });
    await nextFrame();
    expect(takeOver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ selectionStart: 2, selectionEnd: 5 }));
    await vi.advanceTimersByTimeAsync(HANDOFF_YIELD_TIMEOUT_MS);
    expect(showEditHere).not.toHaveBeenCalled();
    await finish(true);
  });

  it.each([
    ['it fails', async (_s: ReturnType<typeof setup>, finish: (ok: boolean) => Promise<void>) => { await finish(false); }],
    ['another document is shown', async ({ page }: ReturnType<typeof setup>, finish: (ok: boolean) => Promise<void>) => { page.documentId = OTHER; await finish(true); }],
  ])('nothing is typed here and the owner recovers: %s', async (_name, change) => {
    const s = setup(async () => ({ status: 'released' }));
    const finish = hold(s.takeOver);
    void s.requester.start(typed('!'));
    await nextFrame();
    const { requestId } = s.pending.target();
    await change(s, finish);
    expect(s.peer.told).toHaveBeenCalledExactlyOnceWith(requestId, false);
    expect(s.completed()).toMatchObject([{ requestId, ok: false }]);
    expect(s.field.value).toBe('Shared text');
    expect(s.pending.active()).toBe(false);
  });

  it('a cancelled request stays cancelled, whatever the takeover says', async () => {
    const { requester, pending, peer, field, takeOver, announced } = setup(async () => ({ status: 'released' }));
    const finish = hold(takeOver);
    void requester.start(typed('!'));
    await nextFrame();
    const { requestId } = pending.target();
    requester.cancel();
    expect(announced).toEqual(['Your typing was not applied.']);
    await finish(true);
    expect(peer.told.mock.calls).toEqual([[requestId, false], [requestId, false]]);
    expect(field.value).toBe('Shared text');
    expect(announced).toHaveLength(1);
  });

  it('a document switched before the next frame is not taken over', async () => {
    const { requester, page, peer, takeOver } = setup(async () => ({ status: 'released' }));
    void requester.start();
    await turns();
    page.documentId = OTHER;
    await nextFrame();
    expect(takeOver).not.toHaveBeenCalled();
    expect(peer.told).toHaveBeenCalledExactlyOnceWith(expect.any(String), false);
  });
});

describe('when another document is shown before the owner has answered (#812)', () => {
  it.each([
    ['yields', { status: 'released' }],
    ['refuses', { status: 'refused', reason: 'private' }],
  ] as const)('the owner in this tab is told at once, whether it %s', async (_name, result) => {
    let answer: (result: SameOriginYieldResult) => void = () => undefined;
    const { requester, page, pending, peer, completed, posted, takeOver, showEditHere } = setup(() => new Promise(resolve => { answer = resolve; }));
    void requester.start();
    const { requestId } = pending.target();
    page.documentId = OTHER;
    answer(result);
    await turns();
    expect(peer.told).toHaveBeenCalledExactlyOnceWith(requestId, false);
    expect(completed()).toEqual([{ type: 'handoff-complete', documentId: DOC, requestId, ok: false }]);
    expect(pending.active()).toBe(false);
    await vi.runAllTimersAsync();
    expect(posted).toHaveLength(1);
    expect(takeOver).not.toHaveBeenCalled();
    expect(showEditHere).not.toHaveBeenCalled();
  });

  it('an owner that may still be giving editing up is told when the wait for it ends', async () => {
    const { requester, page, pending, peer, completed, takeOver, showEditHere, released } = setup();
    await requester.start();
    const { requestId } = pending.target();
    page.documentId = OTHER;
    await vi.advanceTimersByTimeAsync(HANDOFF_YIELD_TIMEOUT_MS);
    expect(peer.told).toHaveBeenCalledExactlyOnceWith(requestId, false);
    expect(completed()).toEqual([{ type: 'handoff-complete', documentId: DOC, requestId, ok: false }]);
    expect(pending.active()).toBe(false);
    released({ requestId, documentId: DOC });
    await nextFrame();
    expect(takeOver).not.toHaveBeenCalled();
    expect(showEditHere).not.toHaveBeenCalled();
  });
});

describe('one request takes over once (#812)', () => {
  /** Paused on Edit here, because no answer came. */
  async function offered() {
    const s = setup();
    await s.requester.start(typed('!'));
    await vi.advanceTimersByTimeAsync(HANDOFF_YIELD_TIMEOUT_MS);
    expect(s.showEditHere).toHaveBeenCalledExactlyOnceWith('unresponsive');
    return { ...s, finish: hold(s.takeOver), requestId: s.pending.target().requestId };
  }
  type Offered = Awaited<ReturnType<typeof offered>>;

  const editHere = (s: Offered): void => { void s.requester.start({ steal: true }); };
  const yields = (s: Offered): void => { s.released(); };
  it.each([
    ['the owner yields while Edit here takes over', true, editHere, yields],
    ['Edit here is chosen while the takeover after a late yield runs', false, yields, editHere],
    ['the owner yields twice', false, yields, yields],
  ])('when %s', async (_name, steal, first, second) => {
    // The second one comes before the takeover has started, or while it runs.
    for (const wait of [turns, nextFrame]) {
      const s = await offered();
      first(s);
      await wait();
      second(s);
      await nextFrame();
      await nextFrame();
      expect(s.takeOver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ steal }));
      await s.finish(true);
      // The owner that yielded late learns how it ended, and the typing is applied once.
      expect(s.completed()).toEqual([{ type: 'handoff-complete', documentId: DOC, requestId: s.requestId, ok: true }]);
      expect(s.field.value).toBe('Shared text!');
      expect(s.pending.active()).toBe(false);
    }
  });

  it('but when the owner has gone back to editing, Edit here chosen meanwhile steals, and the typing is kept', async () => {
    // Edit here is chosen before the takeover has started, or while it waits for the owner's lock.
    for (const wait of [turns, nextFrame]) {
      const s = await offered();
      yields(s);
      await wait();
      editHere(s);
      await nextFrame();
      expect(s.takeOver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ steal: false }));
      await s.finish(false);
      s.pending.hold({ kind: 'paste', text: '?' });
      await nextFrame();
      expect(s.takeOver).toHaveBeenCalledTimes(2);
      expect(s.takeOver).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: DOC, steal: true }));
      expect(s.completed()).toEqual([]);
      await s.finish(true);
      expect(s.completed()).toEqual([{ type: 'handoff-complete', documentId: DOC, requestId: s.requestId, ok: true }]);
      expect(s.field.value).toBe('Shared text!?');
      expect(s.pending.active()).toBe(false);
    }
  });

  it('a takeover that fails says that the typing was lost, and the choice of Edit here ends with its request', async () => {
    const s = await offered();
    yields(s);
    await nextFrame();
    editHere(s);
    await s.finish(false);
    await nextFrame();
    await s.finish(false);
    expect(s.takeOver).toHaveBeenCalledTimes(2);
    expect(s.announced).toEqual(['Your typing was not applied.']);
    expect(s.completed()).toEqual([{ type: 'handoff-complete', documentId: DOC, requestId: s.requestId, ok: false }]);
    // The next request asks first again.
    await s.requester.start();
    yields(s);
    await nextFrame();
    await s.finish(false);
    await nextFrame();
    expect(s.takeOver).toHaveBeenCalledTimes(3);
    expect(s.pending.active()).toBe(false);
    expect(s.announced).toHaveLength(1);
  });

  it('and nothing is stolen for a document that is no longer shown', async () => {
    const s = await offered();
    yields(s);
    await nextFrame();
    editHere(s);
    s.page.documentId = OTHER;
    await s.finish(false);
    await nextFrame();
    expect(s.takeOver).toHaveBeenCalledOnce();
    expect(s.pending.active()).toBe(false);
  });

  it.each(['saving', 'private'] as const)('and a late refusal ("%s") does not end or pause it', async reason => {
    const s = await offered();
    editHere(s);
    await nextFrame();
    s.refused(reason);
    expect(s.announced).toEqual([]);
    expect(s.showEditHere).toHaveBeenCalledOnce();
    await s.finish(true);
    expect(s.takeOver).toHaveBeenCalledOnce();
    expect(s.field.value).toBe('Shared text!');
  });

  it('also if the wait for an answer would end before the next frame', async () => {
    const { requester, takeOver, showEditHere, released } = setup();
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, HANDOFF_YIELD_TIMEOUT_MS + 1));
    await requester.start();
    released();
    await vi.advanceTimersByTimeAsync(HANDOFF_YIELD_TIMEOUT_MS + 1);
    expect(showEditHere).not.toHaveBeenCalled();
    expect(takeOver).toHaveBeenCalledOnce();
  });
});

describe('unsaved text in this window', () => {
  it('is never replaced without consent', async () => {
    const { requester, page, pending, confirmDiscard, posted } = setup();
    page.dirty = true;
    confirmDiscard.mockResolvedValueOnce(false);
    await requester.start();
    expect(pending.active()).toBe(false);
    expect(posted).toEqual([]);
    await requester.start();
    expect(pending.active()).toBe(true);
    expect(posted).toHaveLength(1);
  });

  it.each([
    ['this window became the owner', (s: ReturnType<typeof setup>) => { s.page.block = ''; }],
    ['the handoff was disposed', (s: ReturnType<typeof setup>) => { s.requester.dispose(); }],
  ])('starts nothing when %s during the question', async (_name, change) => {
    const s = setup();
    s.page.dirty = true;
    const answer = hold(s.confirmDiscard);
    void s.requester.start();
    change(s);
    await answer(true);
    expect(s.pending.active()).toBe(false);
    expect(s.posted).toEqual([]);
  });
});

it('starts only from a read-only window that could become the owner', async () => {
  const { requester, page, field, pending } = setup();
  const allowed: EditBlock[] = (['', 'busy', 'lost', 'unsupported', 'error'] as const).filter(block => { page.block = block; return requester.mayStart(); });
  expect(allowed).toEqual(['busy', 'lost', 'error']);
  field.disabled = true;
  expect(requester.mayStart()).toBe(false);
  await requester.start();
  field.disabled = false;
  page.viewMode = true;
  expect(requester.mayStart()).toBe(false);
  await requester.start();
  page.viewMode = false;
  requester.dispose();
  await requester.start();
  expect(pending.active()).toBe(false);
});

describe('cancel', () => {
  it('tells the owner, and says that typing was lost also while paused on Edit here', async () => {
    const { requester, pending, peer, completed, announced, hideEditHere, refused } = setup();
    await requester.start();
    const { requestId } = pending.target();
    refused('private');
    hideEditHere.mockClear();
    requester.cancel();
    expect(hideEditHere).toHaveBeenCalledOnce();
    expect(announced).toEqual(['Your typing was not applied.']);
    expect(peer.told).toHaveBeenCalledExactlyOnceWith(requestId, false);
    expect(completed()).toEqual([{ type: 'handoff-complete', documentId: DOC, requestId, ok: false }]);
  });

  it('only hides Edit here when no request is in flight', () => {
    const { requester, peer, posted, announced, hideEditHere } = setup();
    requester.cancel();
    expect(hideEditHere).toHaveBeenCalledOnce();
    expect([peer.told.mock.calls, posted, announced]).toEqual([[], [], []]);
  });
});
