import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInputCompatibility, type InspectRendered } from './input-compatibility';

/** Stands in for the module Worker serving `serveRender(self)`; the test decides when it answers. */
class FakeWorker {
  static jobs: FakeWorker[] = [];
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminate = vi.fn();
  postMessage = vi.fn<(request: { id: number; markdown: string; options: unknown }) => void>();
  constructor() { FakeWorker.jobs.push(this); }
  emit(data: unknown) { this.onmessage?.({ data } as MessageEvent<unknown>); }
  ready() { this.emit({ kind: 'ready' }); }
  request(index = -1) { return this.postMessage.mock.calls.at(index)![0]; }
  reply(html: string, messages: unknown[] = [], index = -1) { this.emit({ id: this.request(index).id, kind: 'ok', payload: { html, messages } }); }
}

const envelope = (values: [string, number][]) => ({ version: 1, values });
const echo: InspectRendered = (html, _locale, snapshot) => html === 'bad' ? undefined : { version: 1, values: [[html, snapshot.values[0]?.[1] ?? 0]] };
const createWorker = () => new FakeWorker() as unknown as Worker;
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => { vi.useFakeTimers(); FakeWorker.jobs = []; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('input compatibility in the render Worker (#748)', () => {
  it('renders in the Worker, never on this thread, and inspects the sanitized HTML here', async () => {
    const inspect = vi.fn(echo);
    const compatibility = createInputCompatibility({ createWorker, inspect });
    const outcome = compatibility.check('# Source', 'de-DE', envelope([['x', 7]]));
    const [worker] = FakeWorker.jobs;
    expect(worker.postMessage).not.toHaveBeenCalled(); // Nothing is sent before the Worker is ready.
    worker.ready();
    expect(worker.request()).toMatchObject({ markdown: '# Source', options: { locale: 'de-DE' } });
    worker.reply('x');
    await expect(outcome).resolves.toEqual({ kind: 'ok', snapshot: { version: 1, values: [['x', 7]] } });
    expect(inspect).toHaveBeenCalledWith('x', 'de-DE', envelope([['x', 7]]));
  });

  it('a newer check supersedes an older one: the older resolves cancelled and its late reply is ignored', async () => {
    const compatibility = createInputCompatibility({ createWorker, inspect: echo });
    const older = compatibility.check('older', 'en', envelope([['a', 1]]));
    FakeWorker.jobs[0].ready();
    const olderWorker = FakeWorker.jobs[0];
    const olderId = olderWorker.request().id;
    const newer = compatibility.check('newer', 'en', envelope([['b', 2]]));
    await expect(older).resolves.toEqual({ kind: 'cancelled' });
    expect(olderWorker.terminate).toHaveBeenCalled();
    // The terminated Worker's queued reply for the older source cannot answer the newer check.
    olderWorker.emit({ id: olderId, kind: 'ok', payload: { html: 'older', messages: [] } });
    const newerWorker = FakeWorker.jobs[1];
    newerWorker.ready();
    expect(newerWorker.request().markdown).toBe('newer');
    newerWorker.reply('newer');
    await expect(newer).resolves.toEqual({ kind: 'ok', snapshot: { version: 1, values: [['newer', 2]] } });
  });

  it('a check settled by the Worker but awaited after a newer call resolves cancelled', async () => {
    const compatibility = createInputCompatibility({ createWorker, inspect: echo });
    const older = compatibility.check('older', 'en', envelope([['a', 1]]));
    const worker = FakeWorker.jobs[0];
    worker.ready();
    // Start the newer check before the older one's microtasks run: the generation decides.
    worker.reply('older');
    const newer = compatibility.check('newer', 'en', envelope([['b', 2]]));
    await expect(older).resolves.toEqual({ kind: 'cancelled' });
    // The same ready Worker serves it.
    expect(FakeWorker.jobs).toHaveLength(1);
    worker.reply('newer');
    await expect(newer).resolves.toEqual({ kind: 'ok', snapshot: { version: 1, values: [['newer', 2]] } });
  });

  it('cancel() and close() retire the running check and stop its Worker', async () => {
    const compatibility = createInputCompatibility({ createWorker, inspect: echo });
    const first = compatibility.check('one', 'en', envelope([]));
    FakeWorker.jobs[0].ready();
    compatibility.cancel();
    await expect(first).resolves.toEqual({ kind: 'cancelled' });
    expect(FakeWorker.jobs[0].terminate).toHaveBeenCalled();
    const second = compatibility.check('two', 'en', envelope([]));
    compatibility.close();
    await expect(second).resolves.toEqual({ kind: 'cancelled' });
  });

  it('an invalid envelope or source is invalid without starting a Worker, and retires the running check', async () => {
    const compatibility = createInputCompatibility({ createWorker, inspect: echo });
    const running = compatibility.check('one', 'en', envelope([]));
    for (const bad of [undefined, { version: 2, values: [] }, envelope([['x', 1], ['x', 2]]), envelope([['x', Infinity]])]) {
      await expect(compatibility.check('src', 'en', bad)).resolves.toEqual({ kind: 'invalid' });
    }
    await expect(running).resolves.toEqual({ kind: 'cancelled' });
    expect(FakeWorker.jobs).toHaveLength(1);
  });

  it('render errors and rejected inputs are invalid', async () => {
    const compatibility = createInputCompatibility({ createWorker, inspect: echo });
    const withError = compatibility.check('a', 'en', envelope([]));
    const worker = FakeWorker.jobs[0];
    worker.ready();
    worker.reply('x', [{ severity: 'error', message: 'Bad', line: 1, column: 1 }]);
    await expect(withError).resolves.toEqual({ kind: 'invalid' });
    const rejected = compatibility.check('b', 'en', envelope([]));
    worker.reply('bad');
    await expect(rejected).resolves.toEqual({ kind: 'invalid' });
  });

  it('past the deadline the check is unavailable, the Worker is stopped, and the next check starts a new one', async () => {
    const compatibility = createInputCompatibility({ createWorker, inspect: echo, deadlineMs: 100 });
    const slow = compatibility.check('slow', 'en', envelope([]));
    FakeWorker.jobs[0].ready();
    await vi.advanceTimersByTimeAsync(100);
    await expect(slow).resolves.toEqual({ kind: 'unavailable' });
    expect(FakeWorker.jobs[0].terminate).toHaveBeenCalled();
    const next = compatibility.check('quick', 'en', envelope([]));
    FakeWorker.jobs[1].ready();
    FakeWorker.jobs[1].reply('q');
    await expect(next).resolves.toMatchObject({ kind: 'ok' });
  });

  it('a Worker that never starts is unavailable after the startup limit', async () => {
    const compatibility = createInputCompatibility({ createWorker, inspect: echo, startupMs: 50 });
    const pending = compatibility.check('x', 'en', envelope([]));
    await vi.advanceTimersByTimeAsync(50);
    await expect(pending).resolves.toEqual({ kind: 'unavailable' });
  });

  it('without Workers the check is unavailable and nothing renders on this thread', async () => {
    vi.stubGlobal('Worker', undefined);
    const inspect = vi.fn(echo);
    await expect(createInputCompatibility({ inspect }).check('x', 'en', envelope([]))).resolves.toEqual({ kind: 'unavailable' });
    expect(inspect).not.toHaveBeenCalled();
  });

  it('a Worker the page may not create (for example in a sandboxed frame) is unavailable', async () => {
    const refuse = () => { throw new DOMException('denied', 'SecurityError'); };
    const compatibility = createInputCompatibility({ createWorker: refuse, inspect: echo });
    const outcome = compatibility.check('x', 'en', envelope([]));
    await flush();
    await expect(outcome).resolves.toEqual({ kind: 'unavailable' });
  });

  it('source over the size bound is unavailable without a Worker job', async () => {
    const compatibility = createInputCompatibility({ createWorker, inspect: echo });
    await expect(compatibility.check('x'.repeat(1_000_001), 'en', envelope([]))).resolves.toEqual({ kind: 'unavailable' });
    expect(FakeWorker.jobs.every(job => job.postMessage.mock.calls.length === 0)).toBe(true);
  });
});
