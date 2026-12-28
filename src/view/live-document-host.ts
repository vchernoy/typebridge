/** Disabled boot/host seam. The ordinary editor host supplies its EXISTING
 * Workspace, Editor surface, Saver, copy and policy callbacks. This selects the
 * correct fresh View/writable host only *after* a validated encrypted read.
 * No production entry point imports this yet; browser boot, renderer, ownership
 * and recovery UI still need explicit integration/acceptance. */
import { unlockStamp } from '../account/unlock-identity';
import { parseOwnerLaunchDescriptor, type OwnerLaunchDescriptor } from './live-owner-descriptor';
import { LIVE_REVISION_MAX } from '../account/live-share-protocol';
import { isScrubbedLive } from '../live-route-scrub';
import { consumeLiveLink, type LiveLinkIdentity } from '../account/live-share-link';
import { createRecipientLiveStore } from '../account/live-share-transport';
import { createOwnerLiveStore, type LiveOwnerAccount } from '../account/live-share-owner';
import { newDraft } from '../editor/drafts';
import type { StoredDraft } from '../editor/indexeddb';
import { createLiveDocumentSession, liveContent, type LiveDocumentStore, type LiveMode, type LiveSessionDeps, type LiveSnapshot } from './live-document-session';

export type OrdinaryLiveHost = Omit<LiveSessionDeps, 'store' | 'initial' | 'mode'> & {
  /** Detach only live hookup. The ordinary host owns local preservation/close. */
  detach(): void;
  /** Hook the live controls to the mounted ordinary host; no secrets passed. */
  attachSession?(session: ReturnType<typeof createLiveDocumentSession>, detach: () => void): void;
};
export interface LiveHostSeed { snapshot: LiveSnapshot; mode: LiveMode; draft: StoredDraft }
interface HostOptions {
  enabled: () => boolean;
  requestedMode: LiveMode;
  signal: AbortSignal;
  onDetach?: () => void;
  /** Must construct the real ordinary host/mirror for this mode, not repurpose
   * a View Saver or silently replace preexisting dirty local data. */
  mountOrdinary: (seed: LiveHostSeed) => Promise<OrdinaryLiveHost>;
}
export type LiveHostResult =
  { kind: 'mounted'; mode: LiveMode; session: ReturnType<typeof createLiveDocumentSession>; detach: () => void }
  | { kind: 'ordinary' | 'invalid' | 'missing' | 'scrub_failed' | 'disabled' | 'denied' | 'unavailable' | 'editor_conflict' };

export async function mountStore(store: LiveDocumentStore, options: HostOptions): Promise<LiveHostResult> {
  if (!options.enabled() || options.signal.aborted) { store.dispose?.(); return { kind: 'disabled' }; }
  let host: OrdinaryLiveHost | undefined;
  const detachHost = () => { try { host?.detach(); } catch { /* Host retains its ordinary recovery policy. */ } };
  try {
    const first = await store.read(options.signal);
    if (!options.enabled() || options.signal.aborted) { store.dispose?.(); return { kind: 'disabled' }; }
    if (first.kind !== 'snapshot') { store.dispose?.(); return { kind: first.kind }; }
    const initial = structuredClone(first.snapshot);
    const mode = options.requestedMode === 'edit' && initial.role === 'edit' && initial.identity.revision < LIVE_REVISION_MAX ? 'edit' : 'view';
    // Mint a separate ordinary document identity before mounting. A normal
    // existing local document (especially the private original) cannot be reused.
    const draft: StoredDraft = { ...newDraft(initial.content.text, initial.content.title), format: initial.content.format, revision: 0 };
    host = await options.mountOrdinary({ snapshot: structuredClone(initial), mode, draft: structuredClone(draft) });
    if (!options.enabled() || options.signal.aborted) { detachHost(); store.dispose?.(); return { kind: 'disabled' }; }
    const shown = host.editor.snapshot(), content = liveContent(shown);
    // Never overwrite another ordinary draft, or a previously recovered local edit,
    // merely because a shared link was opened. Host can offer its ordinary copy flow.
    if (host.workspace.documentId() !== draft.id || shown.id !== draft.id || shown.private ||
        content.title !== initial.content.title || content.text !== initial.content.text || content.format !== initial.content.format) {
      detachHost(); store.dispose?.(); return { kind: 'editor_conflict' };
    }
    const ordinary = host;
    const session = createLiveDocumentSession({ ...ordinary, store, initial, mode,
      allowed: () => options.enabled() && !options.signal.aborted && ordinary.allowed() });
    let detached = false;
    const detach = () => {
      if (detached) return;
      detached = true; options.signal.removeEventListener('abort', detach); session.close(); detachHost(); options.onDetach?.();
    };
    options.signal.addEventListener('abort', detach, { once: true });
    if (options.signal.aborted || !options.enabled()) { detach(); return { kind: 'disabled' }; }
    try { ordinary.attachSession?.(session, detach); } catch { detach(); return { kind: 'unavailable' }; }
    session.start();
    return { kind: 'mounted', mode, session, detach };
  } catch {
    detachHost(); store.dispose?.();
    return { kind: 'unavailable' };
  }
}

/** Call before any network/bootstrap/telemetry that could inspect location. A
 * malformed/missing live route cannot fall through to opening an ordinary doc. */
export async function openRecipientLiveHost(options: HostOptions & {
  location: Pick<Location, 'origin' | 'pathname' | 'search' | 'hash'>;
  history: Pick<History, 'replaceState'>;
  fetchImpl?: typeof fetch;
}): Promise<LiveHostResult> {
  const origin = options.location.origin;
  const route = consumeLiveLink(options.location, options.history);
  if (route.kind !== 'live') return { kind: route.kind };
  if (!options.enabled() || options.signal.aborted) return { kind: 'disabled' };
  try {
    if (options.location.origin !== origin) return { kind: 'scrub_failed' };
    const path = options.location.pathname;
    const active = () => options.enabled() && !options.signal.aborted && options.location.origin === origin &&
      options.location.pathname === path && isScrubbedLive(options.location);
    const store = await createRecipientLiveStore(origin, route.capability, (url, init) => {
      if (!active()) return Promise.reject(new Error('Live request cancelled'));
      return (options.fetchImpl ?? fetch)(url, init);
    });
    return mountStore(store, { ...options, enabled: active });
  } catch { return { kind: 'unavailable' }; }
}

/** Owner host gets an authenticated identity from explicit owner selection,
 * not the guest link or its key. History and Save Back are separate owner actions. */
export async function openOwnerLiveHost(account: LiveOwnerAccount, identity: LiveLinkIdentity, options: HostOptions): Promise<LiveHostResult> {
  return mountStore(createOwnerLiveStore(account, identity), options);
}


/** Owner-window opening requires a freshly unlocked account in that window.
 * The descriptor is a selection, never authorization. It cannot change the
 * original binding, epoch or role and a restored older head is rejected. */
export async function openSelectedOwnerLiveHost(account: LiveOwnerAccount, descriptor: OwnerLaunchDescriptor, options: Omit<HostOptions, 'requestedMode'> & { allowLocalMirror: boolean }): Promise<LiveHostResult> {
  const selected = parseOwnerLaunchDescriptor(descriptor);
  if (!selected || (selected.mode === 'edit' && !options.allowLocalMirror)) return { kind: 'invalid' };
  if (!options.enabled() || options.signal.aborted) return { kind: 'disabled' };
  const unlocked = unlockStamp(account.use());
  if (!unlocked || unlocked.keyId !== selected.keyId) return { kind: 'denied' };
  const opening = () => options.enabled() && !options.signal.aborted && unlockStamp(account.unlocked) === unlocked;
  const store = createOwnerLiveStore(account, selected.identity, selected, () => options.enabled() && !options.signal.aborted);
  // Preserve the local document after lock, but immediately end remote
  // authorization. Opening itself remains fenced throughout awaited operations.
  let mounted = false;
  const holder: { session?: ReturnType<typeof createLiveDocumentSession> } = {};
  const changed = () => { if (unlockStamp(account.unlocked) !== unlocked) holder.session?.endAccess(); };
  const unsubscribe = account.onChange(changed);
  const result = await mountStore(store, { ...options, requestedMode: selected.mode, enabled: () => { const enabled = options.enabled(); if (!enabled) store.dispose?.(); return enabled && (mounted || opening()); },
    onDetach: () => { unsubscribe(); options.onDetach?.(); } });
  if (result.kind !== 'mounted') { unsubscribe(); return result; }
  if (!opening()) { result.detach(); return { kind: 'denied' }; }
  mounted = true; holder.session = result.session; changed();
  return result;
}
