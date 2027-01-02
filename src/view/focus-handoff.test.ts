import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFocusHandoff } from './focus-handoff';
import { HANDOFF_SAVING_WAIT_MS, HANDOFF_YIELD_TIMEOUT_MS, type HandoffMessage, type HandoffSnapshot } from './handoff';

/** Minimal textarea stand-in — unit tests stay node-only (no happy-dom). */
function makeField(initial = 'private text'): HTMLTextAreaElement {
  const listeners = new Map<string, Set<EventListener>>();
  let value = initial;
  let selectionStart = initial.length;
  let selectionEnd = initial.length;
  const field = {
    get value() { return value; },
    set value(next: string) { value = next; },
    get selectionStart() { return selectionStart; },
    get selectionEnd() { return selectionEnd; },
    disabled: false,
    readOnly: true,
    addEventListener(type: string, listener: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    setSelectionRange(start: number, end: number) {
      selectionStart = start;
      selectionEnd = end;
    },
    setRangeText(replacement: string, start: number, end: number, mode: string) {
      value = value.slice(0, start) + replacement + value.slice(end);
      if (mode === 'end') selectionStart = selectionEnd = start + replacement.length;
    },
    dispatchEvent(event: Event) {
      for (const listener of listeners.get(event.type) ?? []) {
        (listener as EventListener).call(field, event);
      }
      return true;
    },
  };
  return field as unknown as HTMLTextAreaElement;
}

beforeEach(() => {
  const self = { frames: { length: 0 } } as unknown as Window;
  Object.defineProperty(self, 'parent', { value: self, configurable: true });
  vi.stubGlobal('window', self);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('installFocusHandoff', () => {
  it('parks ownership and returns a snapshot for same-origin dirty yield', async () => {
    const field = makeField();
    const snapshot: HandoffSnapshot = {
      text: 'private text',
      title: 'Untitled document',
      dirty: true,
      private: false,
      revision: 1,
    };
    const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
    const beginParkFreeze = vi.fn();
    const finishParkRelease = vi.fn(async () => undefined);
    const discardParkedText = vi.fn(async () => undefined);
    const recoverParkedOwnership = vi.fn(async () => undefined);
    const controller = installFocusHandoff({
      field,
      windowId: 'alpha',
      instanceId: 'owner-1',
      channel: null,
      getDocumentId: () => DOC,
      isViewMode: () => false,
      isOwner: () => true,
      editBlock: () => '',
      isComposing: () => false,
      isTransitioning: () => false,
      isSaving: () => false,
      saveSettled: async () => undefined,
      saveFailed: () => false,
      isDirty: () => true,
      autosaveOn: () => false,
      confirmDiscardDirtyForHandoff: async () => true,
      flushSave: async () => undefined,
      captureSnapshot: () => snapshot,
      beginParkFreeze,
      finishParkRelease,
      discardParkedText,
      recoverParkedOwnership,
      takeOver: async () => false,
      announce: () => undefined,
      showEditHere: () => undefined,
    });

    const result = await controller.hooks.__typebridgeYieldForHandoff!({
      documentId: DOC,
      fromInstanceId: 'reader-1',
      requestId: 'req-1',
    });
    expect(result).toEqual({ status: 'released', snapshot });
    expect(beginParkFreeze).toHaveBeenCalledTimes(1);
    expect(finishParkRelease).toHaveBeenCalledTimes(1);
    expect(discardParkedText).not.toHaveBeenCalled();

    controller.hooks.__typebridgeHandoffComplete?.('req-1', true);
    await Promise.resolve();
    expect(discardParkedText).toHaveBeenCalledWith(DOC);
    expect(recoverParkedOwnership).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('recovers parked text when takeover confirmation fails', async () => {
    const field = makeField();
    const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
    const recoverParkedOwnership = vi.fn(async () => undefined);
    const discardParkedText = vi.fn(async () => undefined);
    const controller = installFocusHandoff({
      field,
      windowId: 'alpha',
      instanceId: 'owner-1',
      channel: null,
      getDocumentId: () => DOC,
      isViewMode: () => false,
      isOwner: () => true,
      editBlock: () => '',
      isComposing: () => false,
      isTransitioning: () => false,
      isSaving: () => false,
      saveSettled: async () => undefined,
      saveFailed: () => false,
      isDirty: () => true,
      autosaveOn: () => false,
      confirmDiscardDirtyForHandoff: async () => true,
      flushSave: async () => undefined,
      captureSnapshot: () => ({ text: 'x', title: 'y', dirty: true, private: false, revision: 1 }),
      beginParkFreeze: () => undefined,
      finishParkRelease: async () => undefined,
      discardParkedText,
      recoverParkedOwnership,
      takeOver: async () => false,
      announce: () => undefined,
      showEditHere: () => undefined,
    });

    await controller.hooks.__typebridgeYieldForHandoff!({
      documentId: DOC,
      fromInstanceId: 'reader-1',
      requestId: 'req-fail',
    });
    controller.hooks.__typebridgeHandoffComplete?.('req-fail', false);
    await Promise.resolve();
    expect(recoverParkedOwnership).toHaveBeenCalledWith(DOC);
    expect(discardParkedText).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('parks for dirty same-tab frame-call yield', async () => {
    const field = makeField();
    const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
    let dirty = true;
    const controller = installFocusHandoff({
      field,
      windowId: 'alpha',
      instanceId: 'owner-1',
      channel: null,
      getDocumentId: () => DOC,
      isViewMode: () => false,
      isOwner: () => true,
      editBlock: () => '',
      isComposing: () => false,
      isTransitioning: () => false,
      isSaving: () => false,
      saveSettled: async () => undefined,
      saveFailed: () => false,
      isDirty: () => dirty,
      autosaveOn: () => false,
      confirmDiscardDirtyForHandoff: async () => true,
      flushSave: async () => undefined,
      captureSnapshot: () => ({ text: 'x', title: 'y', dirty: true, private: false, revision: 1 }),
      beginParkFreeze: () => { dirty = true; },
      finishParkRelease: async () => undefined,
      discardParkedText: async () => undefined,
      recoverParkedOwnership: async () => undefined,
      takeOver: async () => false,
      announce: () => undefined,
      showEditHere: () => undefined,
    });

    await expect(controller.hooks.__typebridgeYieldForHandoff!({
      documentId: DOC,
      fromInstanceId: 'reader-1',
      requestId: 'req-1',
    })).resolves.toMatchObject({ status: 'released' });
    controller.dispose();
  });

  it('replays keys buffered before an Edit here steal', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      return setTimeout(() => cb(0), 0) as unknown as number;
    });
    vi.stubGlobal('InputEvent', class extends Event {
      inputType: string;
      data: string | null;
      constructor(
        type: string,
        init: { inputType?: string; data?: string | null; bubbles?: boolean; cancelable?: boolean } = {},
      ) {
        super(type, init);
        this.inputType = init.inputType ?? '';
        this.data = init.data ?? null;
      }
    });
    vi.useFakeTimers();
    const field = makeField('Shared handoff text');
    const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
    const showEditHere = vi.fn();
    let block: 'busy' | '' = 'busy';
    const takeOver = vi.fn(async () => {
      block = '';
      field.readOnly = false;
      return true;
    });
    const controller = installFocusHandoff({
      field,
      windowId: 'beta',
      instanceId: 'reader-1',
      channel: null,
      getDocumentId: () => DOC,
      isViewMode: () => false,
      isOwner: () => false,
      editBlock: () => block,
      isComposing: () => false,
      isTransitioning: () => false,
      isSaving: () => false,
      saveSettled: async () => undefined,
      saveFailed: () => false,
      isDirty: () => false,
      autosaveOn: () => true,
      confirmDiscardDirtyForHandoff: async () => true,
      flushSave: async () => undefined,
      captureSnapshot: () => ({ text: 'x', title: 'y', dirty: false, private: false, revision: 1 }),
      beginParkFreeze: () => undefined,
      finishParkRelease: async () => undefined,
      discardParkedText: async () => undefined,
      recoverParkedOwnership: async () => undefined,
      takeOver,
      announce: () => undefined,
      showEditHere,
    });

    // Seed the pending buffer the same way a typed key would during the wait.
    (controller.requestHandoff as (options?: {
      steal?: boolean;
      initialBuffer?: { kind: 'type'; text: string }[];
    }) => void)({
      initialBuffer: [{ kind: 'type', text: '!' }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.pending()).toBe(true);

    await vi.advanceTimersByTimeAsync(HANDOFF_YIELD_TIMEOUT_MS);
    expect(showEditHere).toHaveBeenCalledWith('unresponsive');
    // Same request stays pending so input remains blocked and the buffer is kept.
    expect(controller.pending()).toBe(true);

    controller.requestHandoff({ steal: true });
    await vi.runAllTimersAsync();
    expect(takeOver).toHaveBeenCalled();
    expect(field.value).toBe('Shared handoff text!');
    controller.dispose();
  });
});

describe('a request that reaches the owner while it is saving (#501)', () => {
  const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
  const request = { documentId: DOC, fromInstanceId: 'reader-1', requestId: 'req-1' };

  /** An owner window whose save is running until `finishSave`. */
  function savingOwner(channel: BroadcastChannel | null = null) {
    vi.useFakeTimers();
    let finishSave = () => undefined as void;
    const settled = new Promise<void>(resolve => { finishSave = resolve; });
    const owner = {
      saving: true, dirty: true, autosaveOn: true, composing: false, saveFailed: false, documentId: DOC,
      beginParkFreeze: vi.fn(), finishParkRelease: vi.fn(async () => undefined), recoverParkedOwnership: vi.fn(async () => undefined),
      flushSave: vi.fn(async () => { owner.dirty = false; }),
      finishSave: async (result: { dirty?: boolean; saveFailed?: boolean } = {}) => {
        Object.assign(owner, { saving: false, dirty: false }, result);
        finishSave();
        await vi.advanceTimersByTimeAsync(0);
      },
    };
    const controller = installFocusHandoff({
      field: makeField(),
      windowId: 'alpha',
      instanceId: 'owner-1',
      channel,
      getDocumentId: () => owner.documentId,
      isViewMode: () => false,
      isOwner: () => true,
      editBlock: () => '',
      isComposing: () => owner.composing,
      isTransitioning: () => false,
      isSaving: () => owner.saving,
      saveSettled: () => settled,
      saveFailed: () => owner.saveFailed,
      isDirty: () => owner.dirty,
      autosaveOn: () => owner.autosaveOn,
      confirmDiscardDirtyForHandoff: async () => true,
      flushSave: owner.flushSave,
      captureSnapshot: () => ({ text: 'x', title: 'y', dirty: true, private: false, revision: 1 }),
      beginParkFreeze: owner.beginParkFreeze,
      finishParkRelease: owner.finishParkRelease,
      discardParkedText: async () => undefined,
      recoverParkedOwnership: owner.recoverParkedOwnership,
      takeOver: async () => false,
      announce: () => undefined,
      showEditHere: () => undefined,
    });
    return { owner, controller };
  }

  /** Another tab as seen from the owner: messages it receives, and a way to send it one. */
  function otherTab() {
    const sent: HandoffMessage[] = [];
    let listener: (event: MessageEvent) => void = () => undefined;
    const channel = {
      postMessage: (message: HandoffMessage) => { sent.push(message); },
      addEventListener: (_type: string, added: typeof listener) => { listener = added; },
      removeEventListener: () => undefined,
      close: () => undefined,
    } as unknown as BroadcastChannel;
    const send = (message: HandoffMessage) => { listener({ data: message } as MessageEvent); };
    return {
      channel, sent,
      ask: () => { send({ v: 1, type: 'handoff-request', fromWindowId: '', at: 1, ...request }); },
      cancel: () => { send({ v: 1, type: 'handoff-complete', documentId: DOC, requestId: 'req-1', ok: false, at: 2 }); },
    };
  }

  /** Makes `step` wait until the returned function is called, which then runs `during` first. */
  function hold(step: { mockImplementation: (next: () => Promise<undefined>) => unknown }, during: () => void = () => undefined) {
    let release = () => undefined as void;
    step.mockImplementation(() => new Promise(resolve => { release = () => { during(); resolve(undefined); }; }));
    return async () => { release(); await vi.advanceTimersByTimeAsync(0); };
  }

  it('yields as soon as the save has finished', async () => {
    const { owner, controller } = savingOwner();
    const answer = controller.hooks.__typebridgeYieldForHandoff!(request);
    await vi.advanceTimersByTimeAsync(HANDOFF_SAVING_WAIT_MS / 2);
    expect(owner.beginParkFreeze).not.toHaveBeenCalled();
    await owner.finishSave();
    await expect(answer).resolves.toEqual({ status: 'released', snapshot: undefined });
    expect(owner.beginParkFreeze).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it('saves what was typed during that save before yielding', async () => {
    const { owner, controller } = savingOwner();
    const answer = controller.hooks.__typebridgeYieldForHandoff!(request);
    await owner.finishSave({ dirty: true });
    await expect(answer).resolves.toEqual({ status: 'released', snapshot: undefined });
    expect(owner.flushSave).toHaveBeenCalledOnce();
    expect(owner.flushSave.mock.invocationCallOrder[0]).toBeLessThan(owner.beginParkFreeze.mock.invocationCallOrder[0]!);
    controller.dispose();
  });

  it('refuses a save that takes too long, and does not yield later', async () => {
    const { owner, controller } = savingOwner();
    const answer = controller.hooks.__typebridgeYieldForHandoff!(request);
    await vi.advanceTimersByTimeAsync(HANDOFF_SAVING_WAIT_MS);
    await expect(answer).resolves.toEqual({ status: 'refused', reason: 'saving' });
    await owner.finishSave();
    expect(owner.beginParkFreeze).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('keeps editing when the requester gives up during the save', async () => {
    const { owner, controller } = savingOwner();
    const answer = controller.hooks.__typebridgeYieldForHandoff!(request);
    controller.hooks.__typebridgeHandoffComplete!('req-1', false);
    await owner.finishSave();
    await expect(answer).resolves.toMatchObject({ status: 'refused' });
    expect(owner.beginParkFreeze).not.toHaveBeenCalled();
    controller.dispose();
  });

  it.each([
    ['a composition started', { composing: true }, 'ime'],
    ['another document is open', { documentId: 'b1b2c3d4-e5f6-4789-a012-3456789abcde' }, 'busy'],
  ] as const)('checks again after the save: %s', async (_name, change, reason) => {
    const { owner, controller } = savingOwner();
    const answer = controller.hooks.__typebridgeYieldForHandoff!(request);
    Object.assign(owner, change);
    await owner.finishSave();
    await expect(answer).resolves.toEqual({ status: 'refused', reason });
    expect(owner.beginParkFreeze).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('still refuses at once while the last save before going private runs', async () => {
    const { owner, controller } = savingOwner();
    owner.autosaveOn = false;
    await expect(controller.hooks.__typebridgeYieldForHandoff!(request)).resolves.toEqual({ status: 'refused', reason: 'saving' });
    controller.dispose();
  });

  it('answers another tab after the save, unless that tab cancelled', async () => {
    for (const cancelled of [false, true]) {
      const tab = otherTab();
      const { owner, controller } = savingOwner(tab.channel);
      tab.ask();
      if (cancelled) tab.cancel();
      expect(tab.sent).toEqual([]);
      await owner.finishSave();
      expect(tab.sent.map(message => message.type)).toEqual([cancelled ? 'handoff-refused' : 'handoff-released']);
      expect(owner.beginParkFreeze).toHaveBeenCalledTimes(cancelled ? 0 : 1);
      controller.dispose();
    }
  });

  // The last save before going private still waits for queued change records then, so nothing is saving.
  it('refuses when Autosave went off during the save, before the last save has started', async () => {
    const { owner, controller } = savingOwner();
    const answer = controller.hooks.__typebridgeYieldForHandoff!(request);
    owner.autosaveOn = false;
    await owner.finishSave({ dirty: true });
    await expect(answer).resolves.toEqual({ status: 'refused', reason: 'saving' });
    expect(owner.beginParkFreeze).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('refuses when Autosave went off while the owner saved for the request', async () => {
    const { owner, controller } = savingOwner();
    owner.saving = false;
    const finishFlush = hold(owner.flushSave);
    const answer = controller.hooks.__typebridgeYieldForHandoff!(request);
    owner.autosaveOn = false;
    await finishFlush();
    await expect(answer).resolves.toEqual({ status: 'refused', reason: 'saving' });
    expect(owner.beginParkFreeze).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('keeps text typed after its last save instead of yielding to another tab', async () => {
    const tab = otherTab();
    const { owner, controller } = savingOwner(tab.channel);
    owner.saving = false;
    // The save committed, and an edit came before it returned.
    const finishFlush = hold(owner.flushSave, () => { owner.dirty = true; });
    tab.ask();
    await finishFlush();
    expect(tab.sent).toMatchObject([{ type: 'handoff-refused', reason: 'saving' }]);
    expect(owner.beginParkFreeze).not.toHaveBeenCalled();

    // The same edit still travels to a window in this tab.
    const answer = controller.hooks.__typebridgeYieldForHandoff!(request);
    await finishFlush();
    await expect(answer).resolves.toMatchObject({ status: 'released', snapshot: { dirty: true } });
    controller.dispose();
  });

  it('keeps editing when the requester gives up while the owner saves for the request (#603)', async () => {
    const { owner, controller } = savingOwner();
    owner.saving = false;
    const finishFlush = hold(owner.flushSave, () => { owner.dirty = false; });
    const answer = controller.hooks.__typebridgeYieldForHandoff!(request);
    controller.hooks.__typebridgeHandoffComplete!('req-1', false);
    await finishFlush();
    await expect(answer).resolves.toMatchObject({ status: 'refused' });
    expect(owner.beginParkFreeze).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('takes editing back at once when the requester gives up during the release (#603)', async () => {
    const tab = otherTab();
    const { owner, controller } = savingOwner(tab.channel);
    Object.assign(owner, { saving: false, dirty: false });
    const finishRelease = hold(owner.finishParkRelease);
    tab.ask();
    tab.cancel();
    expect(owner.beginParkFreeze).toHaveBeenCalledOnce();
    expect(owner.recoverParkedOwnership).not.toHaveBeenCalled();
    await finishRelease();
    expect(owner.recoverParkedOwnership).toHaveBeenCalledExactlyOnceWith(DOC);
    expect(tab.sent.map(message => message.type)).toEqual(['handoff-refused']);
    expect(vi.getTimerCount()).toBe(0);
    controller.dispose();
  });
});

describe('a yield that is still parked when this window goes on', () => {
  const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';

  async function parkedOwner() {
    vi.useFakeTimers();
    const discardParkedText = vi.fn(async () => undefined);
    const recoverParkedOwnership = vi.fn(async () => undefined);
    const closed = vi.fn();
    const controller = installFocusHandoff({
      field: makeField(),
      windowId: 'alpha',
      instanceId: 'owner-1',
      channel: { postMessage: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, close: closed } as unknown as BroadcastChannel,
      getDocumentId: () => DOC,
      isViewMode: () => false,
      isOwner: () => true,
      editBlock: () => '',
      isComposing: () => false,
      isTransitioning: () => false,
      isSaving: () => false,
      saveSettled: async () => undefined,
      saveFailed: () => false,
      isDirty: () => true,
      autosaveOn: () => false,
      confirmDiscardDirtyForHandoff: async () => true,
      flushSave: async () => undefined,
      captureSnapshot: () => ({ text: 'x', title: 'y', dirty: true, private: false, revision: 1 }),
      beginParkFreeze: () => undefined,
      finishParkRelease: async () => undefined,
      discardParkedText,
      recoverParkedOwnership,
      takeOver: async () => false,
      announce: () => undefined,
      showEditHere: () => undefined,
    });
    await controller.hooks.__typebridgeYieldForHandoff!({ documentId: DOC, fromInstanceId: 'reader-1', requestId: 'req-1' });
    return { controller, discardParkedText, recoverParkedOwnership, closed };
  }

  it('is left to the document switch that cancels it', async () => {
    const { controller, discardParkedText, recoverParkedOwnership } = await parkedOwner();
    controller.cancel();
    controller.hooks.__typebridgeHandoffComplete!('req-1', true);
    await vi.runAllTimersAsync();
    expect(discardParkedText).not.toHaveBeenCalled();
    expect(recoverParkedOwnership).not.toHaveBeenCalled();
  });

  it('is taken back on dispose, which also leaves nothing behind on the page', async () => {
    const { controller, recoverParkedOwnership, closed } = await parkedOwner();
    expect(Object.keys(window)).toContain('__typebridgeYieldForHandoff');
    controller.dispose();
    expect(recoverParkedOwnership).toHaveBeenCalledExactlyOnceWith(DOC);
    expect(closed).toHaveBeenCalledOnce();
    expect(Object.keys(window).filter(name => name.startsWith('__typebridge'))).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a request of this read-only window', () => {
  const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
  const FRAME_MS = 16;
  const owner = (answer: () => Promise<{ status: 'released' }>) => ({
    __typebridgeOwnsDocument: () => true, __typebridgeYieldForHandoff: answer, __typebridgeHandoffComplete: vi.fn(),
  });

  /** `peer` is the editing window of this tab; without one, another tab has the document. */
  function reader(peer?: ReturnType<typeof owner>) {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, FRAME_MS));
    vi.stubGlobal('window', { parent: { frames: { length: 1, 0: peer ?? {} } } });
    vi.stubGlobal('InputEvent', class extends Event {});
    const field = makeField('Shared text');
    const sent: HandoffMessage[] = [];
    let receive: (event: MessageEvent) => void = () => undefined;
    const takeOver = vi.fn<(input: object) => Promise<boolean>>(async () => true);
    const announced: string[] = [];
    const controller = installFocusHandoff({
      field,
      windowId: 'beta',
      instanceId: 'reader-1',
      channel: {
        postMessage: (message: HandoffMessage) => { sent.push(message); },
        addEventListener: (_type: string, added: typeof receive) => { receive = added; },
        removeEventListener: () => undefined,
        close: () => undefined,
      } as unknown as BroadcastChannel,
      getDocumentId: () => DOC,
      isViewMode: () => false,
      isOwner: () => false,
      editBlock: () => 'busy',
      isComposing: () => false,
      isTransitioning: () => false,
      isSaving: () => false,
      saveSettled: async () => undefined,
      saveFailed: () => false,
      isDirty: () => false,
      autosaveOn: () => true,
      confirmDiscardDirtyForHandoff: async () => true,
      flushSave: async () => undefined,
      captureSnapshot: () => ({ text: 'x', title: 'y', dirty: false, private: false, revision: 1 }),
      beginParkFreeze: () => undefined,
      finishParkRelease: async () => undefined,
      discardParkedText: async () => undefined,
      recoverParkedOwnership: async () => undefined,
      takeOver,
      announce: text => { announced.push(text); },
      showEditHere: () => undefined,
    });
    return {
      controller, field, sent, takeOver, announced,
      type: (key: string) => { field.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key })); },
      /** The other tab yields. */
      released: () => {
        const { requestId } = sent.find(message => message.type === 'handoff-request')!;
        receive({ data: { v: 1, type: 'handoff-released', at: 1, documentId: DOC, toInstanceId: 'reader-1', requestId } } as MessageEvent);
      },
    };
  }

  it('takes nothing over if it is cancelled between the release and the next frame', async () => {
    const { controller, sent, takeOver, announced, type, released } = reader();
    type('a');
    await vi.advanceTimersByTimeAsync(0);
    released();
    controller.cancel(); // as when the document is deleted in another window
    expect(controller.pending()).toBe(false);
    await vi.advanceTimersByTimeAsync(FRAME_MS);
    expect(takeOver).not.toHaveBeenCalled();
    expect(sent.map(message => message.type)).toEqual(['handoff-request', 'handoff-complete']);
    expect(sent[1]).toMatchObject({ documentId: DOC, requestId: sent[0]!.requestId, ok: false });
    expect(announced).toEqual(['Your typing was not applied.']);
  });

  it('asks no other tab if it is cancelled while this tab is asked', async () => {
    const { controller, sent, takeOver, type } = reader(owner(() => new Promise(() => undefined)));
    type('a');
    controller.cancel();
    await vi.advanceTimersByTimeAsync(HANDOFF_YIELD_TIMEOUT_MS);
    expect(sent.map(message => message.type)).toEqual(['handoff-complete']);
    expect(takeOver).not.toHaveBeenCalled();
  });

  it('goes where the last click was, also if the browser then resets the selection', async () => {
    const { field, takeOver, type, released } = reader();
    type('a');
    await vi.advanceTimersByTimeAsync(0);
    field.setSelectionRange(3, 3);
    field.dispatchEvent(new Event('click'));
    field.setSelectionRange(0, 0);
    released();
    await vi.advanceTimersByTimeAsync(FRAME_MS);
    expect(takeOver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ selectionStart: 3, selectionEnd: 3, fromText: 'Shared text' }));
  });
});
