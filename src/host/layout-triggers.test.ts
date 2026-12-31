import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HOST_LAYOUT_MODE_KEY } from './layout-mode';
import { watchLayoutTriggers } from './layout-triggers';

let host: EventTarget;
let queries: EventTarget[];
let calls: string[];
const fire = (type: string, fields = {}) => { host.dispatchEvent(Object.assign(new Event(type), fields)); };
const watch = () => watchLayoutTriggers({
  root: {} as HTMLElement,
  onResize: () => { calls.push('resize'); },
  onModeChange: preference => { calls.push(`mode ${preference}`); },
});

beforeEach(() => {
  calls = [];
  queries = [];
  host = new EventTarget();
  vi.stubGlobal('window', host);
  vi.stubGlobal('matchMedia', () => {
    const query = new EventTarget();
    queries.push(query);
    return query;
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('passes on a preference chosen here, and rereads it for other changes', () => {
  watch();
  fire('typebridge-layout-mode', { detail: { preference: 'stacked' } });
  fire('storage', { key: HOST_LAYOUT_MODE_KEY });
  fire('storage', { key: null });
  fire('storage', { key: 'typebridge.appearance.v1' });
  queries[1].dispatchEvent(new Event('change'));
  fire('resize');
  expect(calls).toEqual(['mode stacked', 'mode undefined', 'mode undefined', 'mode undefined', 'resize']);
});

it('stops', () => {
  watch()();
  fire('typebridge-layout-mode');
  fire('storage', { key: null });
  fire('resize');
  for (const query of queries) query.dispatchEvent(new Event('change'));
  expect(calls).toEqual([]);
});
