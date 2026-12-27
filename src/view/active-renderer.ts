/** Loaded only for Rendered Markdown: the editor's Preview, the Share preview, the reading page and embeds. */
import { createRenderClient, type RenderPayload } from '@vchernoy/active-runtime/render';
import { RenderError } from './render-failure';

export { mountDocument, renderTitle } from './mount-document';

/** The largest document rendered here, in UTF-8 bytes; the same as for Edit's problem check. */
export const MAX_RENDER_BYTES = 1_000_000;
/** Time to download the Worker (about 280 KB) on a slow connection. A document can't lengthen it. */
const STARTUP_MS = 60_000;

/**
 * Markdown to sanitized HTML in a Worker with a deadline, so no document can freeze the page: even a
 * short one can keep the Markdown parser busy for minutes. There is no fallback on the page's own
 * thread. One render at a time, so each view that renders keeps its own renderer.
 */
export function createDocumentRenderer() {
  const client = createRenderClient({
    createWorker: () => new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' }),
    maxSourceBytes: MAX_RENDER_BYTES,
    startupMs: STARTUP_MS,
  });
  return {
    async render(text: string, locale: string): Promise<RenderPayload> {
      const outcome = await client.render(text, { locale, quizManifest: true });
      if (outcome.kind !== 'ok') throw new RenderError(outcome.kind);
      return outcome.payload;
    },
    /** Stop a render that is still running. */
    cancel: () => client.cancel(),
    /** Stop, and let the Worker go. A later render starts a new one. */
    close: () => client.close(),
  };
}
