/** Disabled internal main-module handoff. A caller must already have an
 * authenticated, decrypted snapshot, an isolated top-level scrubbed editor URL,
 * and explicit local policy approval. No URL parser, key or grant belongs here.
 * The production editor entry never invokes this module's mount function. */
import type { LiveHostSeed, OrdinaryLiveHost } from './live-document-host';
import { liveContent } from './live-document-session';
import { parseLiveIdentity, parseLiveContent } from '../account/live-share-protocol';
import { liveEditorCanRepresent } from './live-main-surface';

export type MainLiveMountLease = {
  readonly seed: LiveHostSeed;
  active(): boolean;
  complete(host: OrdinaryLiveHost): void;
  fail(): void;
};
export type MainMountClaim = { kind: 'ordinary' } | { kind: 'blocked' } | { kind: 'live'; lease: MainLiveMountLease };

type GuardedRequest = {
  seed: LiveHostSeed;
  signal: AbortSignal;
  enabled: () => boolean;
  /** Explicit acceptance of a separate plaintext local draft in Edit mode. */
  allowLocalMirror: boolean;
  /** App's just-scrubbed, isolated live location, never the original share URL. */
  isolated: () => boolean;
  loadMain: () => Promise<unknown>;
};

function validSeed(seed: LiveHostSeed): boolean {
  const { draft, snapshot, mode } = seed, fields = liveContent(draft);
  return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(draft.id) &&
    draft.id !== snapshot.identity.id && draft.revision === 0 && !draft.private &&
    fields.title === snapshot.content.title && fields.text === snapshot.content.text && fields.format === snapshot.content.format &&
    !!parseLiveIdentity(snapshot.identity) && !!parseLiveContent(snapshot.content) && liveEditorCanRepresent(snapshot.content) &&
    (snapshot.role === 'view' || snapshot.role === 'edit') && (mode === 'view' || (mode === 'edit' && snapshot.role === 'edit'));
}

/** Single instance per page/module. A failed/aborted launch leaves a tombstone:
 * a late main import must not fall through to ordinary private document boot. */
export function createMainLiveMountGate() {
  let started = false, claimed = false, lease: MainLiveMountLease | undefined;
  return {
    mount(options: GuardedRequest): Promise<OrdinaryLiveHost> {
      if (started || claimed || options.signal.aborted || !options.enabled() || !options.isolated() || !validSeed(options.seed) || (options.seed.mode === 'edit' && !options.allowLocalMirror)) {
        return Promise.reject(new Error('Live host not available'));
      }
      started = true;
      // Explicit field allowlist. Never let an extra property supplied by a
      // caller (including a capability or account binding) enter a local draft.
      const incoming = options.seed;
      const identity = parseLiveIdentity(incoming.snapshot.identity)!;
      const content = parseLiveContent(incoming.snapshot.content)!;
      const seed: LiveHostSeed = { mode: incoming.mode, snapshot: { identity, content, role: incoming.snapshot.role },
        draft: { id: incoming.draft.id, ...content, revision: 0, updatedAt: Date.now() } };
      return new Promise<OrdinaryLiveHost>((resolve, reject) => {
        let settled = false, successful = false;
        const active = () => (!settled || successful) && options.enabled() && options.isolated() && !options.signal.aborted;
        const fail = () => {
          if (settled) return;
          settled = true; options.signal.removeEventListener('abort', fail);
          lease = undefined;
          reject(new Error('Live host not available'));
        };
        lease = { seed, active, fail, complete(host) {
          if (settled || !claimed || !active()) { try { host.detach(); } finally { fail(); } return; }
          successful = true; settled = true; lease = undefined; options.signal.removeEventListener('abort', fail);
          resolve(host);
        } };
        options.signal.addEventListener('abort', fail, { once: true });
        if (!active()) { fail(); return; }
        void Promise.resolve().then(options.loadMain).then(() => {
          if (!claimed) fail();
        }, fail);
      });
    },
    claim(markedLive: boolean): MainMountClaim {
      if (claimed) return { kind: 'blocked' };
      claimed = true;
      if (lease?.active() && markedLive) { const value = lease; lease = undefined; return { kind: 'live', lease: value }; }
      if (lease) lease.fail();
      return started || markedLive ? { kind: 'blocked' } : { kind: 'ordinary' };
    },
  };
}
const gate = createMainLiveMountGate();

/** Only a disabled/local experiment can call this; there is no production route
 * or URL/config override. User-specific owner and anonymous capabilities stay
 * exclusively inside the existing outer host factory. */
export function mountExistingMainLiveHost(seed: LiveHostSeed, options: { enabled: () => boolean; signal: AbortSignal; allowLocalMirror: boolean }): Promise<OrdinaryLiveHost> {
  return gate.mount({ seed, ...options, isolated: () => window.top === window &&
    window.location.search === '?live=1' && !window.location.hash &&
    document.documentElement.dataset.liveBoot !== undefined,
  loadMain: () => import('../main') });
}

/** Must be called by actual main before ordinary initialization or reading
 * private document metadata. A direct unseeded live import fails closed. */
export function claimExistingMainLiveHost(): MainMountClaim {
  return gate.claim(!!document.documentElement.dataset.liveBoot ||
    new URLSearchParams(window.location.search).has('live') || window.location.hash.startsWith('#live='));
}
