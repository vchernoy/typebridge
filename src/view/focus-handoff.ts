/**
 * #175 step 4: pointer into a read-only window’s text triggers cooperative
 * same-tab handoff (in-memory snapshot) or cross-tab release / Edit here.
 *
 * Two-phase yield: the owner parks (releases the lock, keeps text) until the
 * requester confirms takeover — never discard private text before success.
 * BroadcastChannel is always cross-tab; snapshots travel only on same-origin
 * frame calls. Steal requires an explicit Edit here after an unresponsive timeout.
 *
 * Every window plays both parts, and this module only puts them together. Asking for editing:
 * handoff-input.ts (clicks and keys in the field), handoff-pending.ts (the request in flight and the
 * input it holds), handoff-selection.ts (where that input goes) and handoff-requester.ts (the
 * steps). Being asked: handoff-owner.ts and handoff-parked.ts (the yield not confirmed yet). Between
 * them: handoff-frames.ts (windows of this tab) and handoff-channel.ts (other tabs).
 */
import type { FocusHandoffHooks } from './handoff';
import { openHandoffChannel } from './handoff-channel';
import { exposeHandoffHooks } from './handoff-frames';
import { listenForHandoffInput } from './handoff-input';
import { createHandoffOwner, type HandoffOwnerHooks } from './handoff-owner';
import { createParkedHandoff, type ParkedHandoffHooks } from './handoff-parked';
import { createPendingHandoff } from './handoff-pending';
import { createHandoffRequester, type HandoffRequesterHooks } from './handoff-requester';
import { createHandoffSelection } from './handoff-selection';

/** What the page provides: everything the parts ask for. */
export type FocusHandoffDeps = HandoffRequesterHooks & HandoffOwnerHooks & ParkedHandoffHooks & {
  channel?: BroadcastChannel | null;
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
  const requester = createHandoffRequester({ ...deps, channel, pending, selection });
  const parked = createParkedHandoff(deps);
  const owner = createHandoffOwner({ ...deps, channel, parked });

  const stopInput = listenForHandoffInput(deps.field, {
    pending: pending.active,
    mayStart: requester.mayStart,
    start: initialBuffer => { void requester.start({ initialBuffer }); },
    hold: pending.hold,
    noteSelection: selection.note,
  });
  const stopMessages = channel.listen(message => {
    if (message.type === 'handoff-request') owner.onRequest(message);
    else if (message.type === 'handoff-complete') owner.onComplete(message);
    else requester.onAnswer(message);
  });
  const hooks: FocusHandoffHooks = {
    __typebridgeOwnsDocument: owner.ownsDocument,
    __typebridgeYieldForHandoff: owner.yieldToWindow,
    __typebridgeHandoffComplete: owner.complete,
  };
  const removeHooks = exposeHandoffHooks(hooks);

  return {
    hooks,
    pending: pending.active,
    requestHandoff: options => { void requester.start(options); },
    cancel: () => {
      requester.cancel();
      // Owner: abandon park without discard/recover — caller is navigating away;
      // dirty handling belongs to the document switch/delete path.
      parked.forget();
    },
    dispose: () => {
      requester.dispose();
      parked.recover();
      stopInput();
      stopMessages();
      channel.close();
      removeHooks();
    },
  };
}
