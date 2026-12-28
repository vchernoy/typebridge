/** Synthetic live URL; history replacement mutates the same Location-like
 * object just as browser history.replaceState does. Test-only. */
export function liveTestLocation(href: string, origin?: string) {
  const location = new URL(href, origin);
  return {
    location,
    history: { replaceState(_state: unknown, _unused: string, path?: string | URL | null) {
      if (path != null) location.href = new URL(path, location.href).href;
    } },
  };
}
