/**
 * Whether a TypeBridge page frames this one (the first-visit welcome shows its own example here).
 * Only a same-origin parent can read `location`; any other site, a sandboxed frame or a top-level
 * visit throws or differs, so the attribution stays (#677). A document cannot frame this page:
 * the renderer drops iframes and the reading pages' policy has `frame-src 'none'`.
 */
export function framedByTypeBridge(win: Pick<Window, 'parent' | 'location'> = window): boolean {
  if (win.parent === win) return false;
  try {
    return win.parent.location.origin === win.location.origin;
  } catch {
    return false;
  }
}
