/** Browser entry gate for the deliberately disabled #692 UI. The first inline
 * editor.html script removes secrets before storage/bootstrap. This fallback
 * also refuses ordinary boot if that script was blocked or failed. No
 * capability is retained, no account import, no fetch. Future enabled boot
 * must replace this early disabled gate with a reviewed one-shot capability
 * handoff rather than reading secrets from storage or the scrubbed URL. */
export type DisabledLiveBoot = 'disabled' | 'missing' | 'invalid' | 'scrub_failed';

export interface EntryLocation {
  pathname: string;
  search: string;
  hash: string;
}

function attemptedLive(location: EntryLocation, early: string | undefined): boolean {
  return early === 'disabled' || early === 'missing' || early === 'invalid' || early === 'scrub_failed'
    || new URLSearchParams(location.search).has('live') || location.hash.startsWith('#live=');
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
  // Never trust an arbitrary dataset value as permission to open a document.
  if (early === 'disabled' || early === 'missing' || early === 'invalid' || early === 'scrub_failed') return early;
  const { pathname, search, hash } = location;
  if (!new URLSearchParams(search).has('live') && !hash.startsWith('#live=')) return undefined;
  const validPath = /^\/(?:[A-Za-z0-9_-]+\/)*editor\.html$/.test(pathname);
  try { history.replaceState(null, '', (validPath ? pathname : '/editor.html') + '?live=1'); }
  catch { return 'scrub_failed'; }
  return !validPath || search !== '?live=1' ? 'invalid' : hash ? 'disabled' : 'missing';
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
