import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEditDiagnostics } from './edit-diagnostics';
import { MAX_MESSAGES, MAX_REPLY_BYTES, MAX_SOURCE_BYTES } from './edit-diagnostics-protocol';

class FakeWorker {
  static jobs: FakeWorker[] = [];
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminate = vi.fn();
  postMessage = vi.fn<(request: { id: number; markdown: string; options: unknown; bounds: unknown }) => void>();
  constructor() { FakeWorker.jobs.push(this); }
  emit(data: unknown) { this.onmessage?.({ data } as MessageEvent<unknown>); }
  lastId() { return this.postMessage.mock.calls.at(-1)![0].id; }
}

beforeEach(() => {
  vi.useFakeTimers(); FakeWorker.jobs = [];
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const request = (text: string) => ({ text, locale: 'en-US' });
const messages = [{ severity: 'error' as const, message: 'Bad', line: 4, column: 2 }];
const diagnostics = { kind: 'result' as const, messages };
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('live Edit diagnostics reusing render-worker (#728)', () => {
  it('debounces, sends only after readiness, preserves quiz flag, and terminates after completion', async () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('old'));
    await vi.advanceTimersByTimeAsync(200);
    checker.check(request('new'));
    await vi.advanceTimersByTime(349);
    expect(FakeWorker.jobs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    const job = FakeWorker.jobs[0];
    expect(job.postMessage).not.toHaveBeenCalled();
    job.emit({ kind: 'ready' });
    expect(job.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      markdown: 'new',
      options: { locale: 'en-US', quizManifest: true },
      diagnosticsOnly: true,
    }));
    job.emit({ id: job.lastId(), kind: 'ok', payload: { html: '<p>ignored</p>', messages, quiz: { groups: [{}] } } });
    await flush();
    expect(receive).toHaveBeenCalledExactlyOnceWith({ ...diagnostics, quiz: true });
    expect(job.terminate).toHaveBeenCalledOnce();
    job.emit({ id: job.lastId(), kind: 'ok', payload: { html: '', messages: [] } });
    await flush();
    expect(receive).toHaveBeenCalledOnce();
  });

  it('never accepts superseded or stopped work, even if a queued reply arrives', async () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('a'));
    await vi.advanceTimersByTimeAsync(350);
    const old = FakeWorker.jobs[0];
    old.emit({ kind: 'ready' });
    const oldId = old.lastId();
    checker.check(request('b'));
    expect(old.terminate).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(350);
    const newJob = FakeWorker.jobs[1];
    newJob.emit({ kind: 'ready' });
    old.emit({ id: oldId, kind: 'ok', payload: { html: '', messages } });
    await flush();
    expect(receive).not.toHaveBeenCalled();
    checker.stop();
    expect(newJob.terminate).toHaveBeenCalledOnce();
    newJob.emit({ id: newJob.lastId(), kind: 'ok', payload: { html: '', messages } });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(receive).not.toHaveBeenCalled();
  });

  it('separates startup and work budgets and recovers on a later revision', async () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('startup'));
    await vi.advanceTimersByTimeAsync(10_349);
    expect(receive).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(receive).toHaveBeenLastCalledWith({ kind: 'unavailable' });
    expect(FakeWorker.jobs[0].terminate).toHaveBeenCalledOnce();
    checker.check(request('slow work'));
    await vi.advanceTimersByTimeAsync(10_349);
    FakeWorker.jobs[1].emit({ kind: 'ready' });
    await vi.advanceTimersByTimeAsync(3499);
    expect(receive).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(receive).toHaveBeenCalledTimes(2);
    expect(FakeWorker.jobs[1].terminate).toHaveBeenCalledOnce();
    checker.check(request('recovered'));
    await vi.advanceTimersByTimeAsync(350);
    const third = FakeWorker.jobs[2];
    third.emit({ kind: 'ready' });
    third.emit({ id: third.lastId(), kind: 'ok', payload: { html: '', messages } });
    await flush();
    expect(receive).toHaveBeenLastCalledWith(diagnostics);
  });

  it('refuses oversized UTF-8, oversized message replies, worker startup failure and transport errors', async () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('😀'.repeat(250001)));
    await vi.advanceTimersByTimeAsync(350);
    expect(FakeWorker.jobs).toHaveLength(0);
    expect(receive).toHaveBeenLastCalledWith({ kind: 'unavailable' });

    checker.check(request('many messages'));
    await vi.advanceTimersByTimeAsync(350);
    FakeWorker.jobs[0].emit({ kind: 'ready' });
    FakeWorker.jobs[0].emit({
      id: FakeWorker.jobs[0].lastId(),
      kind: 'ok',
      payload: { html: '', messages: Array.from({ length: MAX_MESSAGES + 1 }, () => ({ severity: 'warning', message: 'w' })) },
    });
    await flush();
    expect(receive).toHaveBeenLastCalledWith({ kind: 'unavailable' });

    checker.check(request('huge reply'));
    await vi.advanceTimersByTimeAsync(350);
    FakeWorker.jobs[1].emit({ kind: 'ready' });
    FakeWorker.jobs[1].emit({
      id: FakeWorker.jobs[1].lastId(),
      kind: 'ok',
      payload: { html: '', messages: [{ severity: 'error', message: 'x'.repeat(MAX_REPLY_BYTES) }] },
    });
    await flush();
    expect(receive).toHaveBeenLastCalledWith({ kind: 'unavailable' });

    checker.check(request('normal'));
    await vi.advanceTimersByTimeAsync(350);
    FakeWorker.jobs[2].onmessageerror?.();
    await flush();
    expect(receive).toHaveBeenCalledTimes(4);
    expect(FakeWorker.jobs[2].terminate).toHaveBeenCalledOnce();

    vi.stubGlobal('Worker', class { constructor() { throw new Error('blocked'); } });
    checker.check(request('blocked'));
    await vi.advanceTimersByTimeAsync(350);
    expect(receive).toHaveBeenCalledTimes(5);
  });

  it('reports a full-payload size failure as unavailable, terminates and recovers on a later revision', async () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('synthetic large rendered payload'));
    await vi.advanceTimersByTimeAsync(350);
    const failed = FakeWorker.jobs[0];
    failed.emit({ kind: 'ready' });
    expect(failed.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      bounds: { maxSourceBytes: MAX_SOURCE_BYTES, maxMessages: MAX_MESSAGES, maxResultBytes: 8 * 1024 * 1024 },
    }));
    // The shared Worker can refuse the full HTML/quiz payload even when diagnostics would fit.
    failed.emit({ id: failed.lastId(), kind: 'result-size' });
    await flush();
    expect(receive).toHaveBeenCalledExactlyOnceWith({ kind: 'unavailable' });
    expect(failed.terminate).toHaveBeenCalledOnce();

    checker.check(request('synthetic recovered revision'));
    await vi.advanceTimersByTimeAsync(350);
    const recovered = FakeWorker.jobs[1];
    recovered.emit({ kind: 'ready' });
    failed.emit({ id: failed.lastId(), kind: 'ok', payload: { html: '', messages: [] } });
    await flush();
    expect(receive).toHaveBeenCalledOnce();
    recovered.emit({ id: recovered.lastId(), kind: 'ok', payload: { html: '<p>ignored</p>', messages } });
    await flush();
    expect(receive).toHaveBeenLastCalledWith(diagnostics);
    expect(recovered.terminate).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(receive).toHaveBeenCalledTimes(2);
  });

  it('prevents default on worker error events so failures do not leak source details', async () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('secret'));
    await vi.advanceTimersByTimeAsync(350);
    const job = FakeWorker.jobs[0];
    const errorEvent = new Event('error', { cancelable: true });
    job.onerror?.(errorEvent);
    await flush();
    expect(errorEvent.defaultPrevented).toBe(true);
    expect(receive).toHaveBeenCalledExactlyOnceWith({ kind: 'unavailable' });
    expect(job.terminate).toHaveBeenCalledOnce();
  });
});
