/** Lazy Share preparation boundary; callers must supply the captured source explicitly. */
import { createRenderClient, type RenderClient, type RenderPayload } from '@vchernoy/active-runtime/render';
import { inspectInputs } from '@vchernoy/active-runtime';
import { captureInputs, inspectInputSnapshot, type InputSnapshot } from '../editor/input-snapshot';

/** Same bounds as Edit's problem check: the Worker is already cached once a page rendered. */
const MAX_SOURCE_BYTES = 1_000_000;
const STARTUP_MS = 10_000;
const WORK_MS = 3_500;

/**
 * - `ok`: the accepted values, in a valid snapshot (empty when the source has no inputs).
 * - `invalid`: the envelope or the source is not usable; callers use the authored defaults.
 * - `unavailable`: no Worker, source over the size bound, or the Worker was too slow or failed;
 *   callers use the authored defaults.
 * - `cancelled`: a newer check, `cancel()` or `close()` replaced this one. Never act on it.
 */
export type CompatibilityOutcome =
  | { kind: 'ok'; snapshot: InputSnapshot }
  | { kind: 'invalid' }
  | { kind: 'unavailable' }
  | { kind: 'cancelled' };

/** Turn sanitized package HTML into accepted values, on the page: it needs a DOM, which a Worker has not. */
export type InspectRendered = (html: string, locale: string, snapshot: InputSnapshot) => InputSnapshot | undefined;

export type InputCompatibilityOptions = {
  /** Trusted factory for the module Worker that serves `serveRender(self)`. Never derived from a document. */
  createWorker?: () => Worker;
  inspect?: InspectRendered;
  startupMs?: number;
  deadlineMs?: number;
};

/** Only sanitized package output crosses this boundary; the root is never attached, no KaTeX or storage. */
export const inspectRendered: InspectRendered = (html, locale, snapshot) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  const inspected = inspectInputs(root, { locale, initialInputs: new Map(snapshot.values) });
  const accepted = captureInputs(inspected.values);
  return accepted.ok ? accepted.snapshot : undefined;
};

const defaultWorker = () => new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' });

/**
 * Check a captured input envelope against source, rendering in ActiveMD's bounded Worker (#748).
 * One check at a time: each `check` supersedes the previous one, which resolves `cancelled` even if
 * its Worker reply arrives later, so a stale result never replaces a newer one. There is no render
 * on this thread: without Workers, or past the deadline, the outcome is `unavailable` (#690).
 * Never logs source or values.
 *
 * For callers (#755):
 * - The Worker stays alive between checks. After a one-off check, call `close()` (and on pagehide).
 * - Source over 1,000,000 UTF-8 bytes is `unavailable` before any Worker starts. Preview has the
 *   same source bound (its 8 MiB is the result bound, which applies here too), so such a document
 *   does not render anywhere; but the 10 s startup here is shorter than Preview's 60 s, so on a slow
 *   first download a check can be `unavailable` where Preview renders. Either way the reader's
 *   values are dropped for the authored defaults: tell the user rather than resetting silently.
 */
export function createInputCompatibility(options: InputCompatibilityOptions = {}) {
  // Without Workers `new Worker` throws inside the client, which then answers `unavailable`.
  const { createWorker = defaultWorker, inspect = inspectRendered, startupMs = STARTUP_MS, deadlineMs = WORK_MS } = options;
  let client: RenderClient | undefined;
  let generation = 0;

  async function check(source: string, locale: string, candidate: unknown): Promise<CompatibilityOutcome> {
    const current = ++generation;
    client?.cancel();
    const checked = inspectInputSnapshot(candidate);
    if (!checked.ok || typeof source !== 'string') return { kind: 'invalid' };
    client ??= createRenderClient({ createWorker, maxSourceBytes: MAX_SOURCE_BYTES, startupMs, deadlineMs });
    const outcome = await client.render(source, { locale });
    if (current !== generation || outcome.kind === 'cancelled') return { kind: 'cancelled' };
    if (outcome.kind === 'render-error') return { kind: 'invalid' };
    if (outcome.kind !== 'ok') return { kind: 'unavailable' };
    return accept(outcome.payload, locale, checked.snapshot);
  }

  function accept(payload: RenderPayload, locale: string, snapshot: InputSnapshot): CompatibilityOutcome {
    if (payload.messages.some(message => message.severity === 'error')) return { kind: 'invalid' };
    const accepted = inspect(payload.html, locale, snapshot);
    return accepted ? { kind: 'ok', snapshot: accepted } : { kind: 'invalid' };
  }

  return {
    check,
    /** Retire the running check: it resolves `cancelled`. */
    cancel(): void {
      ++generation;
      client?.cancel();
    },
    /** Cancel and let the Worker go, e.g. on pagehide. A later check starts a new one. */
    close(): void {
      ++generation;
      client?.close();
      client = undefined;
    },
  };
}
