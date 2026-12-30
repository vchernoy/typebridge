import { expect, test, type Page } from '@playwright/test';
import { addFixtureScript } from './csp-fixture';
import { build } from 'vite';
import { resolve } from 'node:path';

type Built = { code: string; workers: { fileName: string; source: string }[] };
let bundle: Built | undefined;
/** The fixture and the module Worker it starts, built by Vite the way the app builds them (#748). */
async function fixture(): Promise<Built> {
  if (bundle) return bundle;
  const built = await build({ configFile: false, logLevel: 'warn', build: { write: false,
    lib: { entry: resolve('e2e/fixtures/input-compatibility.ts'), formats: ['es'], fileName: 'fixture' },
    rolldownOptions: { output: { codeSplitting: false } },
  } });
  const outputs = (Array.isArray(built) ? built : [built]).flatMap(output => 'output' in output ? output.output : []);
  const code = outputs.find(output => output.type === 'chunk');
  if (!code || code.type !== 'chunk') throw new Error('No fixture');
  const workers = outputs.flatMap(output => output.type === 'asset' && /render-worker-[^/]+\.js$/.test(output.fileName)
    ? [{ fileName: output.fileName, source: String(output.source instanceof Uint8Array ? new TextDecoder().decode(output.source) : output.source) }] : []);
  if (workers.length !== 1) throw new Error('Expected one render Worker');
  return bundle = { code: code.code, workers };
}

/** The reading page, with its Content-Security-Policy, so the Worker must satisfy `worker-src 'self'`. */
async function open(page: Page) {
  const { code, workers } = await fixture();
  for (const worker of workers) {
    await page.context().route(`**/${worker.fileName}`, route => route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: worker.source }));
  }
  const requests: string[] = [];
  page.context().on('request', request => { requests.push(new URL(request.url()).origin); });
  await page.goto('/read.html');
  await addFixtureScript(page, code, 'module');
  // Every request, the Worker's included, stays on this site.
  return () => requests.filter(origin => origin !== new URL(page.url()).origin);
}

type Fixture = {
  createInputCompatibility: (options?: { deadlineMs?: number }) => {
    check: (source: string, locale: string, value: unknown) => Promise<{ kind: string; snapshot?: unknown }>;
    close: () => void;
  };
  renderActive: (source: string) => unknown;
};

async function compatible(page: Page, source: string, values: unknown) {
  const external = await open(page);
  const outcome = await page.evaluate(async ({ source, values }) => {
    const before = document.body.innerHTML;
    let opens = 0, writes = 0;
    const open = IDBFactory.prototype.open, set = Storage.prototype.setItem;
    IDBFactory.prototype.open = function (...args) { opens++; return open.apply(this, args); };
    Storage.prototype.setItem = function (...args) { writes++; return set.apply(this, args); };
    try {
      const { createInputCompatibility } = (window as unknown as { CompatibilityFixture: Fixture }).CompatibilityFixture;
      const compatibility = createInputCompatibility();
      const outcome = await compatibility.check(source, 'en', values);
      compatibility.close();
      return { result: outcome.kind === 'ok' ? outcome.snapshot : outcome.kind, opens, writes, unchanged: document.body.innerHTML === before };
    } finally { IDBFactory.prototype.open = open; Storage.prototype.setItem = set; }
  }, { source, values });
  expect(external()).toEqual([]);
  return outcome;
}
const snapshot = (values: [string, number][]) => ({ version: 1, values });
const source = '```calc\ninput x = 2 in 1..10\ninput seed = 3 in 0..20\ny = x + seed\n```\n\n:input[x] :value[y]\n\n$y={{y}}$';

// The expectations below are those of the synchronous version: moving to the Worker changes no result.
test('compatibility uses accepted runtime inputs including model-only values, without visible or stored changes', async ({ page }) => {
  expect(await compatible(page, source, snapshot([['x', 7], ['seed', 8], ['y', 99], ['removed', 4]]))).toEqual({ result: snapshot([['x', 7], ['seed', 8]]), opens: 0, writes: 0, unchanged: true });
});

test('changed source skips incompatible names and values and fills current authored defaults', async ({ page }) => {
  const changed = source.replace('input x = 2 in 1..10', 'input renamed = 4 in 1..6').replace('y = x + seed', 'y = renamed + seed').replace(':input[x]', ':input[renamed]');
  expect(await compatible(page, changed, snapshot([['x', 7], ['seed', 30]]))).toEqual({ result: snapshot([['renamed', 4], ['seed', 3]]), opens: 0, writes: 0, unchanged: true });
});

test('invalid envelopes and invalid source are unavailable, while no-input source has accepted empty state', async ({ page }) => {
  for (const invalid of [undefined, { version: 2, values: [] }, snapshot([['x', 4], ['x', 5]]), snapshot([['x', Infinity]])]) {
    expect((await compatible(page, source, invalid)).result).toBe('invalid');
  }
  expect((await compatible(page, '```calc\ninput x =\n```', snapshot([]))).result).toBe('invalid');
  expect(await compatible(page, 'Plain Markdown without inputs', snapshot([['x', 7]]))).toEqual({ result: snapshot([]), opens: 0, writes: 0, unchanged: true });
});

test('all rendered controls can narrow a numeric input beyond its model range', async ({ page }) => {
  const narrowed = source.replace(':input[x]', ':input[x]{min=1 max=6} :input[x]{widget=slider min=1 max=6}');
  expect(await compatible(page, narrowed, snapshot([['x', 7], ['seed', 8]]))).toEqual({ result: snapshot([['x', 2], ['seed', 8]]), opens: 0, writes: 0, unchanged: true });
});

// A source the Markdown parser needs a while for (nested images, ActiveMD #702), with inputs.
const heavy = (depth: number) => '```calc\ninput x = 2 in 1..10\n```\n\n:input[x]\n\n' + '!['.repeat(depth) + 'x' + '](b)'.repeat(depth);

test('a slow check leaves the page responsive, and a stale check never answers (#748)', async ({ page }) => {
  test.setTimeout(90_000);
  const external = await open(page);
  const result = await page.evaluate(async ({ slow, quick }) => {
    const { createInputCompatibility, renderActive } = (window as unknown as { CompatibilityFixture: Fixture }).CompatibilityFixture;
    /** Longest pause between 10 ms timer ticks while `work` runs: how long the page could not respond. */
    const longestPause = async (work: () => unknown) => {
      let last = performance.now(), longest = 0;
      const timer = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 10);
      const started = performance.now();
      const value = await work();
      longest = Math.max(longest, performance.now() - last);
      clearInterval(timer);
      return { value, longest, elapsed: performance.now() - started };
    };
    const blocking = await longestPause(() => { renderActive(slow); });
    const compatibility = createInputCompatibility({ deadlineMs: 60_000 });
    const values = { version: 1, values: [['x', 7]] };
    const worker = await longestPause(() => compatibility.check(slow, 'en', values));
    // An older check that a newer one replaces resolves cancelled, even though it started first.
    const older = compatibility.check(slow + '\n\nolder', 'en', { version: 1, values: [['x', 9]] });
    const newer = compatibility.check(quick, 'en', values);
    const ordered = [await older, await newer].map(outcome => outcome.kind === 'ok' ? outcome.snapshot : outcome.kind);
    compatibility.close();
    return { blocking: blocking.longest, worker: { pause: worker.longest, elapsed: worker.elapsed, outcome: worker.value }, ordered };
  }, { slow: heavy(900), quick: heavy(1) });
  // The same source holds a page's own thread for a long stretch; through the Worker it does not.
  expect(result.blocking).toBeGreaterThan(300);
  expect(result.worker.elapsed).toBeGreaterThan(300);
  expect(result.worker.pause).toBeLessThan(150);
  expect(result.worker.outcome).toEqual({ kind: 'ok', snapshot: snapshot([['x', 7]]) });
  expect(result.ordered).toEqual(['cancelled', snapshot([['x', 7]])]);
  expect(external()).toEqual([]);
});

test('past the deadline a check is unavailable and the next one still works (#748)', async ({ page }) => {
  test.setTimeout(60_000);
  await open(page);
  const result = await page.evaluate(async ({ slow }) => {
    const { createInputCompatibility } = (window as unknown as { CompatibilityFixture: Fixture }).CompatibilityFixture;
    const compatibility = createInputCompatibility({ deadlineMs: 200 });
    const values = { version: 1, values: [['x', 7]] };
    const timedOut = await compatibility.check(slow, 'en', values);
    const next = await compatibility.check('```calc\ninput x = 2 in 1..10\n```\n\n:input[x]', 'en', values);
    compatibility.close();
    return [timedOut, next].map(outcome => outcome.kind === 'ok' ? outcome.snapshot : outcome.kind);
  }, { slow: heavy(2000) });
  expect(result).toEqual(['unavailable', snapshot([['x', 7]])]);
});
