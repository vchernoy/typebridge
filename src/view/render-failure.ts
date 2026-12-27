import type { RenderOutcome } from '@vchernoy/active-runtime/render';

/** Why a document has no rendered view. `cancelled`: a newer render or `cancel()` took over. */
export class RenderError extends Error {
  constructor(readonly kind: Exclude<RenderOutcome['kind'], 'ok'>) { super(kind); }
}

/** What to say in place of the rendered document. */
export function renderFailureText(error: unknown): string {
  const kind = error instanceof RenderError ? error.kind : undefined;
  if (kind === 'timeout') return 'This document takes too long to render.';
  if (kind === 'source-size' || kind === 'result-size') return 'This document is too large to render.';
  return 'Could not render this document.';
}
