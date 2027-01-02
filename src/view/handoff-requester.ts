/**
 * The read-only window's side of a focus handoff (#175 step 4): asks the editing window for the
 * document, takes editing over once it yields, and applies the input held meanwhile. The windows of
 * this tab are asked first, then the other tabs. An owner that keeps private text or doesn't answer
 * is never overruled here: the person is offered Edit here, and only that steals.
 *
 * A request can end, and another document can be shown, during any await, so both are checked again
 * after each one. The question about unsaved text comes before there is a request: the document is
 * read after it.
 */
import {
  HANDOFF_YIELD_TIMEOUT_MS,
  handoffRefuseGuidance,
  replayBufferedInsert,
  type BufferedInsert,
  type HandoffRefuseReason,
  type HandoffRefusedMessage,
  type HandoffReleasedMessage,
  type HandoffSnapshot,
  type SameOriginYieldResult,
  type YieldRequest,
} from './handoff';
import type { HandoffChannel } from './handoff-channel';
import { notifyPeersComplete, requestSameOriginYield } from './handoff-frames';
import type { HandoffTarget, PendingHandoff } from './handoff-pending';
import type { HandoffSelection } from './handoff-selection';
import { mayRetryEditOwnership, type EditBlock } from './ownership';
import type { WindowId } from './window-id';

export type HandoffRequesterHooks = {
  field: HTMLTextAreaElement;
  windowId: WindowId | undefined;
  instanceId: string;
  getDocumentId: () => string;
  isViewMode: () => boolean;
  editBlock: () => EditBlock;
  isDirty: () => boolean;
  /**
   * When this window still holds unsaved text after a prior loss, ask before starting
   * a handoff that will replace it with the owner's state. Return false to abort.
   */
  confirmDiscardDirtyForHandoff: () => Promise<boolean>;
  /**
   * Become owner after a cooperative release. `snapshot` is set only for same-tab
   * unsaved/private transfer; otherwise reread IndexedDB under the new fence.
   */
  takeOver: (input: {
    documentId: string;
    snapshot: HandoffSnapshot | undefined;
    selectionStart: number;
    selectionEnd: number;
    /** Reader text the selection offsets were measured against. */
    fromText: string;
    steal: boolean;
  }) => Promise<boolean>;
  announce: (message: string) => void;
  showEditHere: (reason: HandoffRefuseReason) => void;
  hideEditHere?: () => void;
};

export type HandoffRequesterDeps = HandoffRequesterHooks & {
  channel: Pick<HandoffChannel, 'post'>;
  pending: PendingHandoff;
  selection: HandoffSelection;
};

export type HandoffRequester = {
  /** Whether input in the field may start a request. */
  mayStart: () => boolean;
  /** Asks for editing. With `steal`, goes on with a request paused on Edit here, or takes over without asking. */
  start: (options?: { steal?: boolean; initialBuffer?: BufferedInsert[] }) => Promise<void>;
  /** Another tab answered a request. */
  onAnswer: (message: HandoffReleasedMessage | HandoffRefusedMessage) => void;
  /** Gives the request up, if one is in flight, and tells a parked owner to recover. */
  cancel: () => void;
  /** Ends the request without telling anyone; nothing starts after this. */
  dispose: () => void;
};

const TYPING_NOT_APPLIED = 'Your typing was not applied.';

export function createHandoffRequester(deps: HandoffRequesterDeps): HandoffRequester {
  const { field, channel, pending, selection } = deps;
  let disposed = false;

  const mayStart = (): boolean =>
    !deps.isViewMode() && !field.disabled && mayRetryEditOwnership(deps.editBlock());

  const endRequest = (): ReturnType<PendingHandoff['end']> => {
    selection.forget();
    return pending.end();
  };

  /** Tells the owner how the takeover ended, so that it discards or recovers its parked text. */
  const report = ({ requestId, documentId }: HandoffTarget, ok: boolean, sameTab: boolean): void => {
    if (sameTab) notifyPeersComplete(requestId, ok);
    channel.post({ type: 'handoff-complete', documentId, requestId, ok });
  };

  /** Another document is shown by now: ends the request, and tells the owner to go on editing (#812). */
  const endIfSwitched = (target: HandoffTarget): boolean => {
    if (deps.getDocumentId() === target.documentId) return false;
    endRequest();
    // It may be in this tab or in another one, and may still be giving editing up.
    report(target, false, true);
    return true;
  };

  const offerEditHere = (reason: HandoffRefuseReason): void => {
    // Keep pending + buffer so keys typed during the wait stay blocked and replayable.
    pending.pause();
    deps.showEditHere(reason);
  };

  /** The owner can't yield just now: say why, and that the typing is lost. */
  const giveUp = (reason: HandoffRefuseReason): void => {
    const { held } = endRequest();
    deps.announce(handoffRefuseGuidance(reason));
    if (held.length > 0) deps.announce(TYPING_NOT_APPLIED);
  };

  /**
   * The owner yielded, or the person chose to steal. `sameTab`: the owner is a window of this tab.
   * Without `steal` it fails when the owner has gone back to editing by then.
   */
  const finishTakeover = async (
    target: HandoffTarget,
    { snapshot, steal = false, sameTab = false }: { snapshot?: HandoffSnapshot; steal?: boolean; sameTab?: boolean },
  ): Promise<void> => {
    const { requestId, documentId } = target;
    pending.beginTakeover();
    await new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); });
    if (!pending.isCurrent(requestId)) return;
    selection.refresh();
    if (endIfSwitched(target)) return;
    const { start, end, fromText } = selection.current();

    // Stays pending so keystrokes during acquire/reread stay buffered.
    const ok = await deps.takeOver({ documentId, snapshot, selectionStart: start, selectionEnd: end, fromText, steal });
    if (!pending.isCurrent(requestId)) {
      report(target, false, sameTab);
      return;
    }
    const stillHere = deps.getDocumentId() === documentId;
    if (!ok && stillHere && !steal && pending.stealChosen()) {
      await finishTakeover(target, { snapshot, steal: true, sameTab });
      return;
    }
    const succeeded = ok && stillHere;
    const { held } = endRequest();
    report(target, succeeded, sameTab);
    if (succeeded) {
      for (const insert of held) replayBufferedInsert(field, insert);
      deps.hideEditHere?.();
      deps.announce('You can edit this document in this window now.');
    } else if (held.length > 0) deps.announce(TYPING_NOT_APPLIED);
  };

  /**
   * Prefer same-origin in-tab yield (may carry unsaved text in memory), but
   * bound the wait so a stalled flush/park cannot swallow input forever.
   */
  const askThisTab = (request: YieldRequest): Promise<SameOriginYieldResult | undefined> => {
    let timedOut = false;
    return Promise.race([
      requestSameOriginYield(request).then(result => {
        if (!timedOut) return result;
        // Owner answered after we already fell through — reject a late park.
        if (result?.status === 'released') report(request, false, true);
        return undefined;
      }),
      new Promise<undefined>(resolve => {
        setTimeout(() => {
          timedOut = true;
          resolve(undefined);
        }, HANDOFF_YIELD_TIMEOUT_MS);
      }),
    ]);
  };

  const ask = async (request: YieldRequest): Promise<void> => {
    const { requestId, documentId } = request;
    const answer = await askThisTab(request);
    if (!pending.isCurrent(requestId) || endIfSwitched(request)) return;
    if (answer?.status === 'released') {
      await finishTakeover(request, { snapshot: answer.snapshot, sameTab: true });
      return;
    }
    if (answer?.status === 'refused') {
      if (answer.reason === 'cross-tab-private' || answer.reason === 'private') offerEditHere(answer.reason);
      else giveUp(answer.reason);
      return;
    }

    // Cross-tab / no peer owner / timed-out same-origin: metadata-only BroadcastChannel.
    channel.post({
      type: 'handoff-request',
      documentId,
      fromWindowId: deps.windowId ?? '',
      fromInstanceId: request.fromInstanceId,
      requestId,
    });
    pending.waitForAnswer(() => {
      if (endIfSwitched(request)) return;
      // Never auto-steal — ask the user; unsaved text in an old/suspended tab must not vanish silently.
      offerEditHere('unresponsive');
    });
  };

  return {
    mayStart,
    start: async (options = {}) => {
      if (disposed || deps.isViewMode()) return;
      // Edit here continues the same pending request (buffer + selection intact).
      if (pending.active()) {
        if (!options.steal) return;
        if (pending.resume(deps.getDocumentId())) {
          deps.hideEditHere?.();
          await finishTakeover(pending.target(), { steal: true });
        } else if (pending.takingOver()) pending.stealIfItFails();
        return;
      }
      if (!mayStart()) return;

      // Dirty after loseOwnership: consent before requesting so we never silently drop private text.
      if (deps.isDirty()) {
        const discard = await deps.confirmDiscardDirtyForHandoff();
        if (!discard || disposed) return;
        // Re-check after the dialog — user may have navigated or ownership may have changed.
        if (!mayRetryEditOwnership(deps.editBlock())) return;
      }

      const documentId = deps.getDocumentId();
      selection.note();
      const requestId = pending.begin(documentId, options.initialBuffer);
      deps.hideEditHere?.();
      if (options.steal) await finishTakeover({ requestId, documentId }, { steal: true });
      else await ask({ documentId, fromInstanceId: deps.instanceId, requestId });
    },
    onAnswer: message => {
      const target = pending.target();
      if (!pending.isCurrent(message.requestId) || message.documentId !== target.documentId) return;
      if (message.toInstanceId !== deps.instanceId) return;
      // Edit here didn't wait for this answer. The owner is told how that takeover ends.
      if (pending.takingOver()) return;
      if (message.type === 'handoff-released') void finishTakeover(target, {});
      else if (message.reason === 'cross-tab-private' || message.reason === 'private' || message.reason === 'unresponsive') {
        offerEditHere(message.reason);
      } else giveUp(message.reason);
    },
    cancel: () => {
      if (!pending.active()) {
        deps.hideEditHere?.();
        return;
      }
      const ended = endRequest();
      deps.hideEditHere?.();
      if (ended.held.length > 0 || ended.paused) deps.announce(TYPING_NOT_APPLIED);
      if (ended.requestId && ended.documentId) report(ended, false, true);
    },
    dispose: () => {
      disposed = true;
      endRequest();
    },
  };
}
