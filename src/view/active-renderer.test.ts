import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { serveRender } from '@vchernoy/active-runtime/render/worker';
import { createDocumentRenderer, MAX_RENDER_BYTES } from './active-renderer';
import { MAX_SOURCE_BYTES } from './edit-diagnostics-protocol';
import { renderFailureText } from './render-failure';

vi.mock('./mount-document', () => ({}));

/** The published Worker code behind the Worker interface; `hang` never answers, as a hostile document. */
let hang = false;
const terminated = vi.fn();
class InlineWorker {
  onmessage?: (event: { data: unknown }) => void;
  scope = { onmessage: null as null | ((event: { data: unknown }) => void), postMessage: (data: unknown) => { queueMicrotask(() => this.onmessage?.({ data })); } };
  constructor() { serveRender(this.scope); }
  postMessage(data: unknown) { if (!hang) this.scope.onmessage!({ data }); }
  terminate() { terminated(); }
}
beforeEach(() => { hang = false; vi.stubGlobal('Worker', InlineWorker); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.clearAllMocks(); });

const failure = (work: Promise<unknown>) => work.then(() => 'rendered', renderFailureText);

it('renders in the Worker, with the quiz manifest', async () => {
  const { html, messages } = await createDocumentRenderer().render('# Hi &copy; :value[1 + 2]', 'en-US');
  expect(html).toContain('Hi ©');
  expect(html).toContain('3');
  expect(messages).toEqual([]);
});

it('stops a document that takes too long, says so, and renders the next one', async () => {
  vi.useFakeTimers();
  hang = true;
  const renderer = createDocumentRenderer();
  const slow = failure(renderer.render('slow', 'en-US'));
  await vi.advanceTimersByTimeAsync(3500);
  expect(await slow).toBe('This document takes too long to render.');
  expect(terminated).toHaveBeenCalledTimes(1);
  hang = false;
  expect((await renderer.render('next', 'en-US')).html).toContain('next');
});

it('says when a document is too large, and never renders without a Worker', async () => {
  expect(MAX_RENDER_BYTES).toBe(MAX_SOURCE_BYTES);
  expect(await failure(createDocumentRenderer().render('x'.repeat(MAX_RENDER_BYTES + 1), 'en-US'))).toBe('This document is too large to render.');
  vi.stubGlobal('Worker', class { constructor() { throw new Error('blocked'); } });
  expect(await failure(createDocumentRenderer().render('x', 'en-US'))).toBe('Could not render this document.');
});

it('a cancelled render rejects, so that its view ignores it', async () => {
  hang = true;
  const renderer = createDocumentRenderer();
  const work = renderer.render('slow', 'en-US');
  renderer.cancel();
  await expect(work).rejects.toMatchObject({ kind: 'cancelled' });
});
