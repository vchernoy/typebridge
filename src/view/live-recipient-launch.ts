/** Local-only recipient launcher. Production inline entry discards fragments
 * and never imports this module. An isolated fixture injects a source-only
 * callback into the early gate, called only AFTER successful scrubbing. */
import { LIVE_REVISION_MAX } from '../account/live-share-protocol';
import { parseScrubbedLiveLink } from '../account/live-share-link';
import { createRecipientLiveStore } from '../account/live-share-transport';
import { latchLiveLifetime, mountStore, type LiveHostResult, type LiveHostSeed, type OrdinaryLiveHost } from './live-document-host';
import type { LiveDocumentStore, LiveMode } from './live-document-session';

type Parts = Pick<Location, 'pathname' | 'search' | 'hash'>;
type Dependencies = {
  apiBase?: string;
  document: Document;
  location: Pick<Location, 'origin' | 'pathname' | 'search' | 'hash'>;
  enabled: () => boolean;
  signal: AbortSignal;
  isolated: () => boolean;
  fetchImpl?: typeof fetch;
  mountOrdinary: (seed: LiveHostSeed, signal: AbortSignal, consent: boolean, active: () => boolean) => Promise<OrdinaryLiveHost>;
};

async function openCapturedStore(parts: Parts, deps: Dependencies, active: () => boolean) {
  const route = parseScrubbedLiveLink(parts);
  if (route.kind !== 'live') return route;
  return { kind: 'store' as const, store: await createRecipientLiveStore(deps.location.origin, route.capability, (url, init) => {
    if (!active()) return Promise.reject(new Error('Live request cancelled'));
    return (deps.fetchImpl ?? fetch)(url, init);
  }, deps.apiBase) };
}

/** View is always the primary action. Edit expressly names plaintext device
 * recovery and publishing; a View-only grant cannot offer Edit. */
export function createRecipientLauncher(deps: Dependencies) {
  let used = false;
  return async (captured: Parts): Promise<LiveHostResult | undefined> => {
    if (used) return undefined;
    used = true;
    const life = new AbortController(), path = captured.pathname, origin = deps.location.origin;
    const active = latchLiveLifetime(() => !life.signal.aborted && !deps.signal.aborted && deps.enabled() && deps.isolated() &&
      deps.location.origin === origin && deps.location.search === '?live=1' && !deps.location.hash && deps.location.pathname === path);
    const status = deps.document.getElementById('live-boot-message');
    const anchor = deps.document.getElementById('live-boot-status');
    const fallback = deps.document.getElementById('live-boot-close');
    let store: LiveDocumentStore | undefined;
    const controls = deps.document.createElement('div');
    const say = (message: string) => { if (status) status.textContent = message; };
    const close = () => {
      deps.signal.removeEventListener('abort', close);
      life.abort(); store?.dispose?.(); store = undefined; controls.remove();
      if (fallback) fallback.hidden = false;
      say('Live Share closed. Reopen the original complete link to start again.');
    };
    if (!active() || !status || !anchor) return { kind: 'disabled' };
    deps.signal.addEventListener('abort', close, { once: true });
    say('Checking this Live Share link…');
    if (fallback) fallback.hidden = true;
    anchor.append(controls);
    const cancel = deps.document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Close Live Share';
    controls.append(cancel); cancel.addEventListener('click', close);
    const fail = (kind: 'ordinary' | 'invalid' | 'missing' | 'scrub_failed' | 'disabled' | 'denied' | 'unavailable' | 'editor_conflict', message: string): LiveHostResult => {
      deps.signal.removeEventListener('abort', close);
      store?.dispose?.(); store = undefined; controls.remove();
      if (fallback) fallback.hidden = false;
      if (!life.signal.aborted) say(message);
      return { kind };
    };
    try {
      const pendingStore = openCapturedStore(captured, deps, active);
      captured = { pathname: path, search: '', hash: '' };
      const opened = await pendingStore;
      if (opened.kind !== 'store') return fail(opened.kind === 'ordinary' ? 'invalid' : opened.kind, 'This Live Share link is invalid or incomplete.');
      store = opened.store;
      if (!active()) { close(); return { kind: 'disabled' }; }
      const first = await store.read(life.signal);
      if (!active()) { close(); return { kind: 'disabled' }; }
      if (first.kind !== 'snapshot') {
        return fail(first.kind, first.kind === 'denied' ? 'Shared access ended or this link is not authorized.' : 'Cannot verify this shared link. Reopen the original link to retry.');
      }
      const capped = first.snapshot.identity.revision >= LIVE_REVISION_MAX;
      say(capped ? 'This working copy reached its revision limit. It opens in memory-only View; ask the owner for a new continuation link.' : first.snapshot.role === 'edit' ? 'Open in View, or explicitly allow editing and a separate local recovery document.' : 'This link allows View only.');
      cancel.remove();
      const button = (label: string) => {
        const b = deps.document.createElement('button'); b.type = 'button'; b.textContent = label;
        controls.append(b); return b;
      };
      const view = button('Open View (memory only)');
      const edit = first.snapshot.role === 'edit' && !capped ? button('Open Edit — allow plaintext local recovery and automatic publishing') : undefined;
      controls.append(cancel);
      return await new Promise<LiveHostResult>(resolve => {
        let started = false;
        const finish = (result: LiveHostResult) => { life.signal.removeEventListener('abort', onAbort); resolve(result); };
        const onAbort = () => finish({ kind: 'disabled' });
        life.signal.addEventListener('abort', onAbort, { once: true });
        const launch = async (mode: LiveMode) => {
          if (started) return;
          started = true; view.disabled = true; if (edit) edit.disabled = true;
          if (!active() || !store) { close(); finish({ kind: 'disabled' }); return; }
          say('Opening shared document…');
          const result = await mountStore(store, {
            enabled: active, requestedMode: mode, signal: life.signal,
            mountOrdinary: seed => deps.mountOrdinary(seed, life.signal, mode === 'edit' && seed.mode === 'edit', active),
          });
          if (result.kind === 'mounted' && active()) {
            store = undefined; controls.remove(); finish(result);
          } else {
            if (result.kind === 'mounted') result.detach();
            finish(fail(result.kind === 'mounted' ? 'disabled' : result.kind, result.kind === 'denied' ? 'Shared access ended.' : 'Could not safely open the shared document. Reopen the original link to retry.'));
          }
        };
        view.addEventListener('click', () => { void launch('view'); });
        edit?.addEventListener('click', () => { void launch('edit'); });
      });
    } catch {
      if (!active()) { close(); return { kind: 'disabled' }; }
      return fail('unavailable', 'Cannot verify this shared link. Reopen the original link to retry.');
    }
  };
}

/** Actual application adapter for an isolated source-injected test entry only.
 * The early callback must supply captured parts after DOM/disabled entry boot.
 * No production entry imports or calls this function. */
export function createExistingRecipientLauncher(options: { enabled: () => boolean; signal: AbortSignal; apiBase?: string }) {
  return createRecipientLauncher({
    document, get location() { return window.location; }, ...options,
    isolated: () => window.top === window && document.documentElement.dataset.liveBoot === 'disabled',
    mountOrdinary: async (seed, signal, consent, active) => {
      const { mountExistingMainLiveHost } = await import('./live-main-mount');
      return mountExistingMainLiveHost(seed, { enabled: active, signal, allowLocalMirror: consent });
    },
  });
}
