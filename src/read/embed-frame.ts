/** The iframe that the first-visit welcome (`src/host/welcome.ts`) builds for its own example. */
const WELCOME_EXAMPLE_FRAME = '#welcome-dialog > iframe.welcome-example';

/**
 * Whether this page is the first-visit welcome's own example, the one place the embed leaves out
 * its attribution (#677). Only that frame qualifies: any other same-origin page that frames
 * embed.html, such as the editor, keeps the notice.
 *
 * `frameElement` is null at top level and whenever the parent's origin differs from this
 * document's: another site, or a frame sandboxed without `allow-same-origin`, whose own origin is
 * opaque even though its URL still names TypeBridge. Browsers that refuse the access instead of
 * returning null throw, which also keeps the notice. A document cannot frame this page: the
 * renderer drops iframes and the reading pages' policy has `frame-src 'none'`.
 */
export function framedByWelcomeExample(win: Pick<Window, 'frameElement'> = window): boolean {
  try {
    return win.frameElement?.matches(WELCOME_EXAMPLE_FRAME) === true;
  } catch {
    return false;
  }
}
