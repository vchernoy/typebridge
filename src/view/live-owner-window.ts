/** Disabled, source-injected cross-window handoff. No authorization is
 * transferred: only a validated selection descriptor over an exact-origin,
 * exact-window, one-shot nonce handshake. No URL, storage or BroadcastChannel
 * carries even this descriptor. */
import { trustedLiveOrigin } from '../account/live-share-transport';
import { newLiveId } from '../account/live-share-link';
import { liveRecord, isLiveId } from '../account/live-share-protocol';
import { parseOwnerLaunchDescriptor, type OwnerLaunchDescriptor } from './live-owner-descriptor';

const READY = 'typebridge-owner-live-ready-v1', SELECT = 'typebridge-owner-live-select-v1', ACK = 'typebridge-owner-live-ack-v1';
const HANDOFF_MS = 20_000;
type WindowPeer = Pick<Window, 'postMessage' | 'closed' | 'close'>;
type MessagePage = Pick<Window, 'addEventListener' | 'removeEventListener' | 'location'>;
export interface PendingOwnerWindow {
  handoff(descriptor: OwnerLaunchDescriptor): Promise<boolean>;
  cancel(): void;
}

/** Reserve a fresh popup synchronously in the button's user gesture. The
 * descriptor is not known/sent until the caller's asynchronous inspect succeeds.
 * True means the independent child accepted the selection, NOT authenticated
 * or mounted a document. Before handoff, abort/timeout closes this empty popup. */
export function reserveOwnerWindow(page: MessagePage & Pick<Window, 'open'>, options: { enabled: () => boolean; signal: AbortSignal }): PendingOwnerWindow | undefined {
  if (!options.enabled() || options.signal.aborted) return;
  let origin: string;
  try { origin = trustedLiveOrigin(page.location.origin); } catch { return; }
  let popup: Window | null;
  try { popup = page.open(origin + '/editor.html?live=1', '_blank'); } catch { return; }
  if (!popup) return;
  let ready: string | undefined, descriptor: OwnerLaunchDescriptor | undefined, sent = false, done = false;
  let resolve!: (ok: boolean) => void;
  const outcome = new Promise<boolean>(yes => { resolve = yes; });
  const finish = (ok: boolean) => {
    if (done) return;
    done = true; clearTimeout(timer); descriptor = undefined;
    page.removeEventListener('message', receive); options.signal.removeEventListener('abort', cancel);
    if (!ok) { try { popup.close(); } catch { /* No credentials were sent. */ } }
    resolve(ok);
  };
  const cancel = () => finish(false);
  const send = () => {
    if (done || sent || !ready || !descriptor) return;
    if (!options.enabled() || options.signal.aborted || popup.closed) { cancel(); return; }
    try { sent = true; popup.postMessage({ type: SELECT, nonce: ready, descriptor }, origin); descriptor = undefined; }
    catch { cancel(); }
  };
  const receive = (event: MessageEvent) => {
    if (done || event.origin !== origin || event.source !== popup) return;
    if (!options.enabled() || options.signal.aborted) { cancel(); return; }
    const record = liveRecord(event.data);
    if (!record || Object.keys(record).length !== 2 || !isLiveId(record.nonce)) return;
    if (record.type === READY && !ready) { ready = record.nonce; send(); }
    else if (record.type === ACK && sent && record.nonce === ready) finish(true);
  };
  const timer = setTimeout(cancel, HANDOFF_MS);
  page.addEventListener('message', receive); options.signal.addEventListener('abort', cancel, { once: true });
  if (!options.enabled() || options.signal.aborted) cancel();
  return {
    handoff(value) {
      if (done || descriptor || sent) return Promise.resolve(false);
      if (!options.enabled() || options.signal.aborted || popup.closed) { cancel(); return outcome; }
      descriptor = parseOwnerLaunchDescriptor(value);
      if (!descriptor) cancel(); else send();
      return outcome;
    },
    cancel,
  };
}

/** Child receiver. Local fixture calls only after the disabled entry verified
 * the empty live route. Child drops opener before acknowledgment and does not
 * inherit any account state. Unauthorized/misrouted messages never launch. */
export function receiveOwnerWindow(page: MessagePage & { opener: WindowPeer | null; top: unknown; self: unknown }, options: {
  enabled: () => boolean; signal: AbortSignal; isolated: () => boolean;
}): Promise<OwnerLaunchDescriptor | undefined> {
  if (!options.enabled() || options.signal.aborted || !options.isolated() || page.top !== page.self || !page.opener) return Promise.resolve(undefined);
  let origin: string;
  try { origin = trustedLiveOrigin(page.location.origin); } catch { return Promise.resolve(undefined); }
  const opener = page.opener, nonce = newLiveId();
  return new Promise(resolve => {
    let done = false;
    const finish = (value?: OwnerLaunchDescriptor) => {
      if (done) return;
      done = true; clearTimeout(timer);
      page.removeEventListener('message', receive); options.signal.removeEventListener('abort', cancel);
      resolve(value);
    };
    const cancel = () => { try { page.opener = null; } catch { /* Do not launch with an attached opener. */ } finally { finish(); } };
    const receive = (event: MessageEvent) => {
      if (done || event.origin !== origin || event.source !== opener) return;
      if (!options.enabled() || options.signal.aborted || !options.isolated()) { cancel(); return; }
      const record = liveRecord(event.data);
      if (!record || Object.keys(record).length !== 3 || record.type !== SELECT || record.nonce !== nonce) return;
      const descriptor = parseOwnerLaunchDescriptor(record.descriptor);
      if (!descriptor) { cancel(); return; }
      try {
        page.opener = null;
        if (page.opener !== null) { finish(); return; }
        opener.postMessage({ type: ACK, nonce }, origin);
        finish(descriptor);
      } catch { finish(); }
    };
    const timer = setTimeout(cancel, HANDOFF_MS);
    page.addEventListener('message', receive); options.signal.addEventListener('abort', cancel, { once: true });
    try { opener.postMessage({ type: READY, nonce }, origin); }
    catch { cancel(); }
  });
}
