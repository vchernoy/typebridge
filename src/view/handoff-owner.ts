/**
 * The editing window's side of a focus handoff (#175 step 4): answers a request for the document it
 * edits. It lets a running save finish, checks that nothing would be lost, freezes the editor,
 * releases the lock and parks its text (handoff-parked.ts) until the requester confirms. Unsaved
 * text goes only to a window of the same tab, in memory; another tab gets a message without text.
 */
import { testKnob } from './embed-api';
import {
  HANDOFF_SAVING_WAIT_MS,
  ownerYieldBlock,
  type HandoffCompleteMessage,
  type HandoffRefuseReason,
  type HandoffRequestMessage,
  type HandoffSnapshot,
  type SameOriginYieldResult,
  type YieldRequest,
} from './handoff';
import type { HandoffChannel } from './handoff-channel';
import type { ParkedHandoff } from './handoff-parked';

export type HandoffOwnerHooks = {
  instanceId: string;
  getDocumentId: () => string;
  isOwner: () => boolean;
  isComposing: () => boolean;
  isTransitioning: () => boolean;
  isSaving: () => boolean;
  /** Resolves once the save that is running now, if any, has finished. */
  saveSettled: () => Promise<void>;
  saveFailed: () => boolean;
  isDirty: () => boolean;
  autosaveOn: () => boolean;
  /** Flush Autosave when on; no-op when off. */
  flushSave: () => Promise<void>;
  captureSnapshot: () => HandoffSnapshot;
  /** Synchronously freeze the editor before capturing a snapshot / awaiting lock release. */
  beginParkFreeze: () => void;
  /** Release the parked lock after the UI is already read-only. */
  finishParkRelease: () => Promise<void>;
};

export type HandoffOwnerDeps = HandoffOwnerHooks & {
  channel: Pick<HandoffChannel, 'post'>;
  parked: Pick<ParkedHandoff, 'documentId' | 'begin' | 'confirm'>;
};

export type HandoffOwner = {
  /** Whether this window edits the document and answers requests for it. */
  ownsDocument: (documentId: string) => boolean;
  /** Answers a window of this tab; unsaved text may go with the answer. */
  yieldToWindow: (request: YieldRequest) => Promise<SameOriginYieldResult>;
  /** Answers another tab, with a message. */
  onRequest: (message: HandoffRequestMessage) => void;
  /** The requester took over, or gave up, also while its request is still being answered. */
  complete: (requestId: string, ok: boolean) => void;
  onComplete: (message: HandoffCompleteMessage) => void;
};

/** A request being answered. The requester can cancel it until the yield is parked. */
type Answer = {
  request: YieldRequest;
  /** True only for same-origin (same-tab) frame calls. */
  allowPrivateTransfer: boolean;
  cancelled: boolean;
};

export function createHandoffOwner(deps: HandoffOwnerDeps): HandoffOwner {
  const { channel, parked } = deps;
  const answering = new Set<Answer>();

  const ownsDocument = (documentId: string): boolean =>
    // Test hook: simulate a suspended owner that never answers. It also hides from same-origin
    // discovery, so the requester falls through to BroadcastChannel and the yield timeout.
    !testKnob('__typebridgeIgnoreHandoffRequests') && deps.isOwner() && deps.getDocumentId() === documentId;

  const yieldBlock = ({ request, allowPrivateTransfer }: Answer): HandoffRefuseReason | '' => ownerYieldBlock({
    isOwner: deps.isOwner() && deps.getDocumentId() === request.documentId,
    composing: deps.isComposing(),
    transitioning: deps.isTransitioning(),
    saving: deps.isSaving(),
    saveFailed: deps.saveFailed(),
    dirty: deps.isDirty(),
    autosaveOn: deps.autosaveOn(),
    allowPrivateTransfer,
  });
  /** Every gate again after a save that began with Autosave on. */
  const blockAfterSave = (answer: Answer): HandoffRefuseReason | '' => {
    if (answer.cancelled) return 'busy';
    // Autosave went off meanwhile: the last save before going private may not have started yet.
    return yieldBlock(answer) || (deps.autosaveOn() ? '' : 'saving');
  };

  /**
   * Let a running save finish instead of refusing the request, so one click is enough (#501).
   * The caller checks every gate again.
   */
  const waitForSave = async (): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      deps.saveSettled().catch(() => undefined),
      new Promise<void>(resolve => { timer = setTimeout(resolve, HANDOFF_SAVING_WAIT_MS); }),
    ]);
    clearTimeout(timer);
  };

  const complete = (requestId: string, ok: boolean): void => {
    if (!ok) for (const answer of answering) if (answer.request.requestId === requestId) answer.cancelled = true;
    parked.confirm(requestId, ok);
  };

  const answerRequest = async (answer: Answer): Promise<SameOriginYieldResult> => {
    const { request, allowPrivateTransfer } = answer;
    let block = yieldBlock(answer);
    // With Autosave off the save is the last one before going private; that switch must finish first.
    if (block === 'saving' && deps.autosaveOn()) {
      await waitForSave();
      block = blockAfterSave(answer);
    }
    if (block) return { status: 'refused', reason: block };

    if (deps.autosaveOn() && deps.isDirty()) {
      await deps.flushSave();
      const afterFlush = blockAfterSave(answer);
      if (afterFlush) return { status: 'refused', reason: afterFlush };
      // Typed after that save: another tab gets no snapshot, so handing over would lose it.
      if (deps.isDirty() && !allowPrivateTransfer) return { status: 'refused', reason: 'saving' };
    }

    // Freeze before capture/release so mid-yield typing cannot miss the snapshot.
    deps.beginParkFreeze();
    const dirty = deps.isDirty();
    // Snapshots only on the same-origin path — never for BroadcastChannel.
    const snapshot = allowPrivateTransfer && dirty ? deps.captureSnapshot() : undefined;
    await deps.finishParkRelease();
    parked.begin(request.requestId, request.documentId);
    // Cancelled while the lock was being released: take editing back now, not after the timeout.
    if (answer.cancelled) {
      complete(request.requestId, false);
      return { status: 'refused', reason: 'busy' };
    }

    if (!allowPrivateTransfer) {
      channel.post({
        type: 'handoff-released',
        documentId: request.documentId,
        toInstanceId: request.fromInstanceId,
        requestId: request.requestId,
      });
    }
    return { status: 'released', snapshot };
  };

  const yieldFor = async (request: YieldRequest, allowPrivateTransfer: boolean): Promise<SameOriginYieldResult> => {
    const answer: Answer = { request, allowPrivateTransfer, cancelled: false };
    answering.add(answer);
    try { return await answerRequest(answer); } finally { answering.delete(answer); }
  };

  const answerOtherTab = async (message: HandoffRequestMessage): Promise<void> => {
    const { documentId, fromInstanceId, requestId } = message;
    // BroadcastChannel is always cross-tab — never allow private transfer.
    const result = await yieldFor({ documentId, fromInstanceId, requestId }, false);
    if (result.status === 'refused') {
      channel.post({ type: 'handoff-refused', documentId, toInstanceId: fromInstanceId, requestId, reason: result.reason });
    }
  };

  return {
    ownsDocument,
    // Direct frame call ⇒ same-tab ⇒ private transfer allowed.
    yieldToWindow: request => yieldFor(request, true),
    onRequest: message => {
      if (message.fromInstanceId === deps.instanceId || !ownsDocument(message.documentId)) return;
      void answerOtherTab(message);
    },
    complete,
    onComplete: message => {
      // A request that is still being answered is not parked yet, and only giving it up matters then (#603).
      if (message.documentId === parked.documentId() || !message.ok) complete(message.requestId, message.ok);
    },
  };
}
