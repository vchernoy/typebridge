import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEditDiagnostics } from './edit-diagnostics';
import type { DiagnosticReply } from './edit-diagnostics-protocol';

class FakeWorker extends EventTarget {
  static jobs: FakeWorker[] = [];
  terminate = vi.fn();
  postMessage = vi.fn();
  constructor() { super(); FakeWorker.jobs.push(this); }
  reply(data: DiagnosticReply) { this.dispatchEvent(new MessageEvent('message', { data })); }
}

beforeEach(() => {
  vi.useFakeTimers(); FakeWorker.jobs = [];
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const request = (text: string) => ({ text, locale: 'en-US' });
const diagnostics = { kind: 'result' as const, messages: [{ severity: 'error' as const, message: 'Bad', line: 4, column: 2 }] };

describe('live Edit diagnostics worker deadline', () => {
  it('debounces, sends only after readiness, and terminates after completion', () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('old'));
    vi.advanceTimersByTime(200);
    checker.check(request('new'));
    vi.advanceTimersByTime(349);
    expect(FakeWorker.jobs).toHaveLength(0);
    vi.advanceTimersByTime(1);
    const job = FakeWorker.jobs[0];
    expect(job.postMessage).not.toHaveBeenCalled();
    job.reply({ kind: 'ready' });
    expect(job.postMessage).toHaveBeenCalledWith(request('new'));
    job.reply(diagnostics);
    expect(receive).toHaveBeenCalledExactlyOnceWith(diagnostics);
    expect(job.terminate).toHaveBeenCalledOnce();
    job.reply(diagnostics);
    expect(receive).toHaveBeenCalledOnce();
  });

  it('never accepts superseded or stopped work, even if a queued reply arrives', () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('a'));
    vi.advanceTimersByTime(350);
    const old = FakeWorker.jobs[0];
    old.reply({ kind: 'ready' });
    checker.check(request('b'));
    expect(old.terminate).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(350);
    const newJob = FakeWorker.jobs[1];
    newJob.reply({ kind: 'ready' });
    old.reply(diagnostics);
    expect(receive).not.toHaveBeenCalled();
    checker.stop();
    expect(newJob.terminate).toHaveBeenCalledOnce();
    newJob.reply(diagnostics);
    vi.advanceTimersByTime(15_000);
    expect(receive).not.toHaveBeenCalled();
  });

  it('separates startup and work budgets and recovers on a later revision', () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('startup'));
    vi.advanceTimersByTime(10_349);
    expect(receive).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(receive).toHaveBeenLastCalledWith({ kind: 'unavailable' });
    expect(FakeWorker.jobs[0].terminate).toHaveBeenCalledOnce();
    checker.check(request('slow work'));
    vi.advanceTimersByTime(10_349);
    FakeWorker.jobs[1].reply({ kind: 'ready' });
    vi.advanceTimersByTime(3499);
    expect(receive).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(receive).toHaveBeenCalledTimes(2);
    expect(FakeWorker.jobs[1].terminate).toHaveBeenCalledOnce();
    checker.check(request('recovered'));
    vi.advanceTimersByTime(350);
    FakeWorker.jobs[2].reply({ kind: 'ready' });
    FakeWorker.jobs[2].reply(diagnostics);
    expect(receive).toHaveBeenLastCalledWith(diagnostics);
  });

  it('refuses oversized UTF-8, worker startup failure and transport errors', () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('😀'.repeat(250001)));
    vi.advanceTimersByTime(350);
    expect(FakeWorker.jobs).toHaveLength(0);
    expect(receive).toHaveBeenLastCalledWith({ kind: 'unavailable' });
    checker.check(request('normal'));
    vi.advanceTimersByTime(350);
    FakeWorker.jobs[0].dispatchEvent(new Event('messageerror'));
    expect(receive).toHaveBeenCalledTimes(2);
    expect(FakeWorker.jobs[0].terminate).toHaveBeenCalledOnce();
    vi.stubGlobal('Worker', class { constructor() { throw new Error('blocked'); } });
    checker.check(request('blocked'));
    vi.advanceTimersByTime(350);
    expect(receive).toHaveBeenCalledTimes(3);
  });

  it('prevents default on worker error events so failures do not leak source details', () => {
    const receive = vi.fn();
    const checker = createEditDiagnostics(receive);
    checker.check(request('secret'));
    vi.advanceTimersByTime(350);
    const job = FakeWorker.jobs[0];
    const errorEvent = new Event('error', { cancelable: true });
    job.dispatchEvent(errorEvent);
    expect(errorEvent.defaultPrevented).toBe(true);
    expect(receive).toHaveBeenCalledExactlyOnceWith({ kind: 'unavailable' });
    expect(job.terminate).toHaveBeenCalledOnce();
  });
});
