/** Browser entry gate for the deliberately disabled #692 UI. The first inline
 * editor.html script removes secrets before storage/bootstrap. This fallback
 * also refuses ordinary boot if that script was blocked or failed. No
 * capability is retained, no account import, no fetch. Future enabled boot
 * must replace this early disabled gate with a reviewed one-shot capability
 * handoff rather than reading secrets from storage or the scrubbed URL. */
import { isAttemptedLive, isScrubbedLive, LIVE_EDITOR_PATH, scrubLiveRoute, type LiveLocationParts } from '../live-route-scrub';

export type DisabledLiveBoot = 'disabled' | 'missing' | 'invalid' | 'scrub_failed';

export type EntryLocation = LiveLocationParts;

function attemptedLive(location: EntryLocation, early: string | undefined): boolean {
  return early === 'disabled' || early === 'missing' || early === 'invalid' || early === 'scrub_failed'
    || isAttemptedLive(location);
}

/** Ensure the live-only referrer policy even when the first inline script was
 * blocked. Existing early policy is reused, not inserted repeatedly. */
export function setLiveNoReferrer(doc: Pick<Document, 'head' | 'createElement'>): void {
  if (doc.head.querySelector('meta[name="referrer"][content="no-referrer"]')) return;
  const policy = doc.createElement('meta');
  policy.name = 'referrer'; policy.content = 'no-referrer';
  doc.head.append(policy);
}

export function disabledLiveBoot(location: EntryLocation, early: string | undefined, history: Pick<History, 'replaceState'>): DisabledLiveBoot | undefined {
  // A prior failed scrub is terminal. For a previously verified early marker,
  // require the actual address still be sanitized; never fall back to ordinary.
  if (early === 'scrub_failed') return early;
  const earlyMarked = early === 'disabled' || early === 'missing' || early === 'invalid';
  if (earlyMarked && isScrubbedLive(location)) return early;
  const result = scrubLiveRoute(location, history);
  if (result.kind === 'ordinary') return earlyMarked ? 'scrub_failed' : undefined;
  if (result.kind === 'scrub_failed') return 'scrub_failed';
  const { pathname, search, hash } = result.captured;
  return !LIVE_EDITOR_PATH.test(pathname) || search !== '?live=1' ? 'invalid' : hash ? 'disabled' : 'missing';
}

const messages: Record<DisabledLiveBoot, string> = {
  disabled: 'Live Share is not available yet. Reopen the original link when the feature is available.',
  missing: 'This Live Share link is missing its access information. Reopen the original complete link.',
  invalid: 'This is not a valid Live Share link.',
  scrub_failed: 'The access information could not be removed from the address. Close this window; do not copy or share its address.',
};

/** Live status is text-only. Do not include a URL, identity, exception or
 * capability; never start the ordinary editor behind a rejected live route. */
export async function bootEditorEntry(deps: {
  location: EntryLocation;
  history: Pick<History, 'replaceState'>;
  root: HTMLElement;
  status: HTMLElement | null;
  close: HTMLElement | null;
  document: Pick<Document, 'head' | 'createElement'>;
  ordinary: () => Promise<unknown>;
}): Promise<'ordinary' | DisabledLiveBoot> {
  if (attemptedLive(deps.location, deps.root.dataset.liveBoot)) setLiveNoReferrer(deps.document);
  const state = disabledLiveBoot(deps.location, deps.root.dataset.liveBoot, deps.history);
  if (!state) { await deps.ordinary(); return 'ordinary'; }
  deps.root.dataset.liveBoot = state;
  if (deps.status) deps.status.textContent = messages[state];
  if (state === 'scrub_failed' && deps.close) deps.close.hidden = true;
  return state;
}
