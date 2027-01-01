/**
 * #175 step 4: pointer into a read-only window’s text triggers cooperative
 * same-tab handoff (in-memory snapshot) or cross-tab release / Edit here.
 *
 * Two-phase yield: the owner parks (releases the lock, keeps text) until the
 * requester confirms takeover — never discard private text before success.
 * BroadcastChannel is always cross-tab; snapshots travel only on same-origin
 * frame calls. Steal requires an explicit Edit here after an unresponsive timeout.
 */
import {
  HANDOFF_YIELD_TIMEOUT_MS,
  handoffRefuseGuidance,
  replayBufferedInsert,
  type BufferedInsert,
  type FocusHandoffHooks,
  type HandoffMessage,
  type HandoffRefuseReason,
  type HandoffSnapshot,
} from './handoff';
import { openHandoffChannel } from './handoff-channel';
import { exposeHandoffHooks, notifyPeersComplete, requestSameOriginYield } from './handoff-frames';
import { listenForHandoffInput } from './handoff-input';
import { createHandoffOwner, type HandoffOwnerHooks } from './handoff-owner';
import { createParkedHandoff, type ParkedHandoffHooks } from './handoff-parked';
import { createPendingHandoff } from './handoff-pending';
import { createHandoffSelection } from './handoff-selection';
import type { EditBlock } from './ownership';
import type { WindowId } from './window-id';

export type FocusHandoffDeps = HandoffOwnerHooks & ParkedHandoffHooks & {
  field: HTMLTextAreaElement;
  windowId: WindowId | undefined;
  channel?: BroadcastChannel | null;
  isViewMode: () => boolean;
  editBlock: () => EditBlock;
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

export type FocusHandoffController = {
  dispose: () => void;
  hooks: FocusHandoffHooks;
  pending: () => boolean;
  /** Start a handoff from user intent (pointer or Edit here). */
  requestHandoff: (options?: { steal?: boolean }) => void;
  /** Cancel an in-flight requester handoff (document switch / navigation). */
  cancel: () => void;
};

export function installFocusHandoff(deps: FocusHandoffDeps): FocusHandoffController {
  const channel = openHandoffChannel(deps.channel);
  const pending = createPendingHandoff();
  const selection = createHandoffSelection(deps.field);
  const parked = createParkedHandoff(deps);
  const owner = createHandoffOwner({ ...deps, channel, parked });
  let disposed = false;

  const clearPending = (): ReturnType<typeof pending.end> => {
    selection.forget();
    return pending.end();
  };

  const offerEditHere = (reason: HandoffRefuseReason): void => {
    // Keep pending + buffer so keys typed during the wait stay blocked and replayable.
    pending.pause();
    deps.showEditHere(reason);
  };

  const applyBuffer = (items: BufferedInsert[]): void => {
    for (const item of items) replayBufferedInsert(deps.field, item);
  };

  const finishTakeover = async (
    snapshot: HandoffSnapshot | undefined,
    steal: boolean,
    requestId: string,
    documentId: string,
    notifySameOrigin: boolean,
  ): Promise<void> => {
    await new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); });
    if (!pending.isCurrent(requestId)) return;
    selection.refresh();
    if (deps.getDocumentId() !== documentId) {
      clearPending();
      if (notifySameOrigin) notifyPeersComplete(requestId, false);
      channel.post({
        type: 'handoff-complete',
        documentId,
        requestId,
        ok: false,
      });
      return;
    }
    const { start, end, fromText } = selection.current();
    // Stays pending so keystrokes during acquire/reread stay buffered.
    pending.stopWaiting();

    const ok = await deps.takeOver({
      documentId,
      snapshot,
      selectionStart: start,
      selectionEnd: end,
      fromText,
      steal,
    });
    if (!pending.isCurrent(requestId)) {
      if (notifySameOrigin) notifyPeersComplete(requestId, false);
      channel.post({
        type: 'handoff-complete',
        documentId,
        requestId,
        ok: false,
      });
      return;
    }
    const stillSameDoc = deps.getDocumentId() === documentId;
    const { held } = clearPending();
    const succeeded = ok && stillSameDoc;
    if (notifySameOrigin) notifyPeersComplete(requestId, succeeded);
    channel.post({
      type: 'handoff-complete',
      documentId,
      requestId,
      ok: succeeded,
    });
    if (succeeded) {
      applyBuffer(held);
      deps.hideEditHere?.();
      deps.announce('You can edit this document in this window now.');
    }
  };

  const startRequest = async (options: {
    steal?: boolean;
    initialBuffer?: BufferedInsert[];
  } = {}): Promise<void> => {
    if (disposed || deps.isViewMode()) return;
    // Edit here continues the same pending request (buffer + selection intact).
    if (pending.active()) {
      if (options.steal && pending.resume(deps.getDocumentId())) {
        deps.hideEditHere?.();
        const { requestId, documentId } = pending.target();
        await finishTakeover(undefined, true, requestId, documentId, false);
      }
      return;
    }
    const block = deps.editBlock();
    if (block !== 'busy' && block !== 'lost' && block !== 'error') return;
    if (deps.field.disabled) return;

    // Dirty after loseOwnership: consent before requesting so we never silently drop private text.
    if (deps.isDirty()) {
      const discard = await deps.confirmDiscardDirtyForHandoff();
      if (!discard || disposed) return;
      // Re-check after the dialog — user may have navigated or ownership may have changed.
      if (deps.editBlock() !== 'busy' && deps.editBlock() !== 'lost' && deps.editBlock() !== 'error') return;
    }

    const documentId = deps.getDocumentId();
    selection.note();
    const requestId = pending.begin(documentId, options.initialBuffer);
    deps.hideEditHere?.();

    const request = {
      documentId,
      fromInstanceId: deps.instanceId,
      requestId,
    };

    if (options.steal) {
      await finishTakeover(undefined, true, request.requestId, documentId, false);
      return;
    }

    // Prefer same-origin in-tab yield (may carry unsaved text in memory), but
    // bound the wait so a stalled flush/park cannot swallow input forever.
    let sameOriginTimedOut = false;
    const local = await Promise.race([
      requestSameOriginYield(request).then(result => {
        if (sameOriginTimedOut) {
          // Owner answered after we already fell through — reject a late park.
          if (result?.status === 'released') {
            notifyPeersComplete(request.requestId, false);
            channel.post({
              type: 'handoff-complete',
              documentId,
              requestId: request.requestId,
              ok: false,
            });
          }
          return undefined;
        }
        return result;
      }),
      new Promise<undefined>(resolve => {
        setTimeout(() => {
          sameOriginTimedOut = true;
          resolve(undefined);
        }, HANDOFF_YIELD_TIMEOUT_MS);
      }),
    ]);
    if (!pending.isCurrent(requestId)) return;
    if (deps.getDocumentId() !== documentId) {
      clearPending();
      return;
    }
    if (local?.status === 'released') {
      await finishTakeover(local.snapshot, false, request.requestId, documentId, true);
      return;
    }
    if (local?.status === 'refused') {
      if (local.reason === 'cross-tab-private' || local.reason === 'private') {
        offerEditHere(local.reason);
      } else {
        const { held } = clearPending();
        deps.announce(handoffRefuseGuidance(local.reason));
        if (held.length > 0) deps.announce('Your typing was not applied.');
      }
      return;
    }

    // Cross-tab / no peer owner / timed-out same-origin: metadata-only BroadcastChannel.
    channel.post({
      type: 'handoff-request',
      documentId,
      fromWindowId: deps.windowId ?? '',
      fromInstanceId: deps.instanceId,
      requestId,
    });

    pending.waitForAnswer(() => {
      if (deps.getDocumentId() !== documentId) {
        clearPending();
        return;
      }
      // Never auto-steal — ask the user; unsaved text in an old/suspended tab must not vanish silently.
      offerEditHere('unresponsive');
    });
  };

  const onChannelMessage = (message: HandoffMessage): void => {
    if (message.type === 'handoff-complete') {
      owner.onComplete(message);
      return;
    }

    if (message.type === 'handoff-request') {
      owner.onRequest(message);
      return;
    }

    const { documentId } = pending.target();
    if (!pending.isCurrent(message.requestId) || message.documentId !== documentId) return;
    if (message.type === 'handoff-released' && message.toInstanceId === deps.instanceId) {
      void finishTakeover(undefined, false, message.requestId, documentId, false);
      return;
    }
    if (message.type === 'handoff-refused' && message.toInstanceId === deps.instanceId) {
      if (
        message.reason === 'cross-tab-private'
        || message.reason === 'private'
        || message.reason === 'unresponsive'
      ) {
        offerEditHere(message.reason);
      } else {
        const { held } = clearPending();
        deps.announce(handoffRefuseGuidance(message.reason));
        if (held.length > 0) deps.announce('Your typing was not applied.');
      }
    }
  };

  const mayStartFromField = (): boolean => {
    if (deps.isViewMode() || deps.field.disabled) return false;
    const block = deps.editBlock();
    return block === 'busy' || block === 'lost' || block === 'error';
  };

  const stopInput = listenForHandoffInput(deps.field, {
    pending: pending.active,
    mayStart: mayStartFromField,
    start: initialBuffer => { void startRequest({ initialBuffer }); },
    hold: pending.hold,
    noteSelection: selection.note,
  });
  const stopListening = channel.listen(onChannelMessage);

  const hooks: FocusHandoffHooks = {
    __typebridgeOwnsDocument: owner.ownsDocument,
    __typebridgeYieldForHandoff: owner.yieldToWindow,
    __typebridgeHandoffComplete: owner.complete,
  };
  const removeHooks = exposeHandoffHooks(hooks);

  return {
    hooks,
    pending: pending.active,
    requestHandoff: (options) => { void startRequest(options); },
    cancel: () => {
      // Requester: abort in-flight takeover and tell a parked peer to recover.
      if (pending.active()) {
        const { requestId, documentId, held, paused } = clearPending();
        deps.hideEditHere?.();
        if (held.length > 0 || paused) deps.announce('Your typing was not applied.');
        if (requestId && documentId) {
          notifyPeersComplete(requestId, false);
          channel.post({
            type: 'handoff-complete',
            documentId,
            requestId,
            ok: false,
          });
        }
      } else {
        deps.hideEditHere?.();
      }
      // Owner: abandon park without discard/recover — caller is navigating away;
      // dirty handling belongs to the document switch/delete path.
      parked.forget();
    },
    dispose: () => {
      disposed = true;
      clearPending();
      parked.recover();
      stopInput();
      stopListening();
      channel.close();
      removeHooks();
    },
  };
}
