/** Lightweight shared verification for the disabled entry and recipient link
 * adapter. No keys, account imports, network or editor initialization. The
 * Location must be live/mutable: a captured pre-replace URL is not proof. */
export type LiveLocationParts = Pick<Location, 'pathname' | 'search' | 'hash'>;
export const LIVE_EDITOR_PATH = /^\/(?:[A-Za-z0-9_-]+\/)*editor\.html$/;
export function isAttemptedLive(location: LiveLocationParts): boolean {
  return new URLSearchParams(location.search).has('live') || location.hash.startsWith('#live=');
}
export function isScrubbedLive(location: LiveLocationParts): boolean {
  return LIVE_EDITOR_PATH.test(location.pathname) && location.search === '?live=1' && !location.hash;
}
export function scrubLiveRoute(location: LiveLocationParts, history: Pick<History, 'replaceState'>):
  { kind: 'ordinary' } | { kind: 'scrub_failed' } | { kind: 'scrubbed'; captured: LiveLocationParts } {
  const { pathname, search, hash } = location;
  const captured = { pathname, search, hash };
  if (!isAttemptedLive(captured)) return { kind: 'ordinary' };
  const sanitizedPath = LIVE_EDITOR_PATH.test(pathname) ? pathname : '/editor.html';
  try {
    history.replaceState(null, '', sanitizedPath + '?live=1');
    if (location.pathname !== sanitizedPath || !isScrubbedLive(location)) return { kind: 'scrub_failed' };
  } catch { return { kind: 'scrub_failed' }; }
  return { kind: 'scrubbed', captured };
}
