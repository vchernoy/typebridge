import type { DiagnosticReply, DiagnosticRequest } from './edit-diagnostics-protocol';
import { MAX_SOURCE_BYTES } from './edit-diagnostics-protocol';

const DEBOUNCE_MS = 350;
const STARTUP_MS = 10_000;
const WORK_MS = 3_500;

/** Each job has its own cancellable worker; the browser may cache its downloaded module.
 * No synchronous fallback. A newer revision, mode transition or pagehide retires the job.
 */
export function createEditDiagnostics(onReply: (reply: Exclude<DiagnosticReply, { kind: 'ready' }>) => void, debounceMs = DEBOUNCE_MS) {
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function stop(): void {
    clearTimeout(timer);
    timer = undefined;
    worker?.terminate();
    worker = undefined;
  }
  function check(request: DiagnosticRequest): void {
    stop();
    timer = setTimeout(() => {
      if (request.text.length > MAX_SOURCE_BYTES || new TextEncoder().encode(request.text).length > MAX_SOURCE_BYTES) {
        onReply({ kind: 'unavailable' });
        return;
      }
      let current: Worker;
      try { current = new Worker(new URL('./edit-diagnostics-worker.ts', import.meta.url), { type: 'module' }); }
      catch { onReply({ kind: 'unavailable' }); return; }
      worker = current;
      let ready = false;
      const finish = (reply: Exclude<DiagnosticReply, { kind: 'ready' }>): void => {
        if (worker !== current) return;
        stop();
        onReply(reply);
      };
      const unavailable = () => finish({ kind: 'unavailable' });
      timer = setTimeout(unavailable, STARTUP_MS);
      const onError = (event: Event) => {
        event.preventDefault(); // A failure must not leak the document source to a console.
        unavailable();
      };
      current.addEventListener('error', onError);
      current.addEventListener('messageerror', unavailable);
      current.addEventListener('message', ({ data }: MessageEvent<DiagnosticReply>) => {
        if (worker !== current) return;
        if (!ready && data.kind === 'ready') {
          ready = true;
          clearTimeout(timer);
          timer = setTimeout(unavailable, WORK_MS);
          try { current.postMessage(request); } catch { unavailable(); }
        } else if (ready && data.kind === 'result') finish(data);
        else unavailable();
      });
    }, debounceMs);
  }
  return { check, stop };
}
