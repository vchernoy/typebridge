/**
 * Direct calls between the windows of one tab during a focus handoff (#175 step 4). A same-origin
 * frame call is same-tab by definition, so this is the only way unsaved text may travel; other
 * tabs get messages without text (handoff-channel.ts).
 */
import type { FocusHandoffHooks, SameOriginYieldResult, YieldRequest } from './handoff';

type PeerWindow = Window & FocusHandoffHooks;

function peerFrames(): PeerWindow[] {
  try {
    if (window.parent === window) return [];
    const frames: PeerWindow[] = [];
    for (let i = 0; i < window.parent.frames.length; i++) {
      try {
        const peer = window.parent.frames[i];
        if (peer && peer !== window) frames.push(peer);
      } catch {
        /* Cross-origin frame. */
      }
    }
    return frames;
  } catch {
    return [];
  }
}

/** Asks the window of this tab that edits the document; undefined when there is none. */
export async function requestSameOriginYield(request: YieldRequest): Promise<SameOriginYieldResult | undefined> {
  for (const peer of peerFrames()) {
    try {
      if (!peer.__typebridgeOwnsDocument?.(request.documentId)) continue;
      if (!peer.__typebridgeYieldForHandoff) continue;
      return await peer.__typebridgeYieldForHandoff(request);
    } catch {
      /* Peer not ready or threw. */
    }
  }
  return undefined;
}

/** Tells the windows of this tab how a takeover ended, so that the parked owner can discard or recover its text. */
export function notifyPeersComplete(requestId: string, ok: boolean): void {
  for (const peer of peerFrames()) {
    try {
      peer.__typebridgeHandoffComplete?.(requestId, ok);
    } catch {
      /* Peer gone. */
    }
  }
}

/** Lets the other windows of this tab call this one; the returned function takes only these hooks away again. */
export function exposeHandoffHooks(hooks: FocusHandoffHooks): () => void {
  const win = window as PeerWindow;
  win.__typebridgeOwnsDocument = hooks.__typebridgeOwnsDocument;
  win.__typebridgeYieldForHandoff = hooks.__typebridgeYieldForHandoff;
  win.__typebridgeHandoffComplete = hooks.__typebridgeHandoffComplete;
  return () => {
    if (win.__typebridgeOwnsDocument === hooks.__typebridgeOwnsDocument) {
      delete win.__typebridgeOwnsDocument;
    }
    if (win.__typebridgeYieldForHandoff === hooks.__typebridgeYieldForHandoff) {
      delete win.__typebridgeYieldForHandoff;
    }
    if (win.__typebridgeHandoffComplete === hooks.__typebridgeHandoffComplete) {
      delete win.__typebridgeHandoffComplete;
    }
  };
}
