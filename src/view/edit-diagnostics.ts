import { createRenderClient, type RenderClient } from '@vchernoy/active-runtime/render';
import { MAX_MESSAGES, MAX_REPLY_BYTES, MAX_SOURCE_BYTES, type DiagnosticReply, type DiagnosticRequest } from './edit-diagnostics-protocol';

const DEBOUNCE_MS = 350;
const STARTUP_MS = 10_000;
const WORK_MS = 3_500;
const utf8 = new TextEncoder();

/** Reuse ActiveMD's bounded render Worker so TypeBridge ships one worker bundle instead of two.
 * Each job still terminates its worker on completion, timeout, superseding revision or stop.
 * No synchronous fallback.
 */
export function createEditDiagnostics(onReply: (reply: Exclude<DiagnosticReply, { kind: 'ready' }>) => void, debounceMs = DEBOUNCE_MS) {
  let client: RenderClient | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop(): void {
    clearTimeout(timer);
    timer = undefined;
    client?.close();
    client = undefined;
  }
  function check(request: DiagnosticRequest): void {
    stop();
    timer = setTimeout(() => {
      timer = undefined;
      if (request.text.length > MAX_SOURCE_BYTES || utf8.encode(request.text).length > MAX_SOURCE_BYTES) {
        onReply({ kind: 'unavailable' });
        return;
      }
      const current = client = createRenderClient({
        createWorker: () => new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' }),
        maxSourceBytes: MAX_SOURCE_BYTES,
        startupMs: STARTUP_MS,
        deadlineMs: WORK_MS,
      });
      void current.render(request.text, { locale: request.locale, quizManifest: true }, { diagnosticsOnly: true }).then(outcome => {
        if (client !== current) return;
        stop();
        if (outcome.kind === 'cancelled') return;
        if (outcome.kind === 'ok') {
          const { messages, quiz } = outcome.payload;
          if (messages.length <= MAX_MESSAGES && utf8.encode(JSON.stringify(messages)).length <= MAX_REPLY_BYTES) {
            onReply({ kind: 'result', messages, ...(quiz?.groups.length ? { quiz: true } : {}) });
            return;
          }
        }
        onReply({ kind: 'unavailable' });
      });
    }, debounceMs);
  }
  return { check, stop };
}
