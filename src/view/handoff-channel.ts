/**
 * Messages between tabs during a focus handoff (#175 step 4): opens the BroadcastChannel, sends to
 * it and passes on what is valid. BroadcastChannel is always cross-tab, so only metadata goes
 * through here; the windows of one tab call each other instead (handoff-frames.ts).
 */
import { HANDOFF_CHANNEL, parseHandoffMessage, type HandoffMessage } from './handoff';

type WithoutStamp<Message> = Message extends HandoffMessage ? Omit<Message, 'v' | 'at'> : never;

export type HandoffChannel = {
  /** Sends a message with the protocol version and the time. Nobody is told when it can't be sent. */
  post: (message: WithoutStamp<HandoffMessage>) => void;
  /** Calls `receive` for each valid message; the returned function stops that. */
  listen: (receive: (message: HandoffMessage) => void) => () => void;
  close: () => void;
};

function openChannel(existing: BroadcastChannel | null | undefined): BroadcastChannel | null {
  if (existing !== undefined) return existing;
  try {
    return typeof BroadcastChannel === 'function' ? new BroadcastChannel(HANDOFF_CHANNEL) : null;
  } catch {
    return null;
  }
}

/** Uses `existing` when given; null means that other tabs can't be reached. */
export function openHandoffChannel(existing: BroadcastChannel | null | undefined): HandoffChannel {
  const channel = openChannel(existing);
  return {
    post: message => {
      try { channel?.postMessage({ v: 1, ...message, at: Date.now() }); } catch { /* Channel may be closed. */ }
    },
    listen: receive => {
      const onMessage = (event: MessageEvent): void => {
        const message = parseHandoffMessage(event.data);
        if (message) receive(message);
      };
      channel?.addEventListener('message', onMessage);
      return () => { channel?.removeEventListener('message', onMessage); };
    },
    close: () => {
      try { channel?.close(); } catch { /* Ignore. */ }
    },
  };
}
