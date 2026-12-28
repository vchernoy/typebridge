import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { bootEditorEntry } from './live-boot';

const html = readFileSync(new URL('../../editor.html', import.meta.url), 'utf8');
const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), match => match[1]!);
const secretLink = '#live=1.' + 'a'.repeat(32) + '.' + 'b'.repeat(32) + '.1.' + 'c'.repeat(42) + 'A.' + 'd'.repeat(42) + 'A';
const base = 'https://typebridge.net';

function actualHead(path: string, deny: boolean | 'noop' = false, runHead = true, runPalette = runHead) {
  const location = new URL(path, base);
  const root = { dataset: {} as Record<string, string> };
  const status = { textContent: 'Live Share is not available yet.' }, close = { hidden: false };
  const policy: Record<string, string>[] = [], storage = vi.fn(() => null);
  const replaceState = vi.fn((_state: unknown, _unused: string, path: string) => {
    if (deny === 'noop') return;
    if (deny) throw new Error('blocked');
    location.href = new URL(path, base).href;
  });
  const history = { replaceState };
  const window = { get location() { return location; }, history };
  const document = { documentElement: root, createElement: () => ({}), head: {
    append: (meta: Record<string, string>) => policy.push(meta),
    querySelector: () => policy.find(p => p.name === 'referrer' && p.content === 'no-referrer'),
  } };
  const context = vm.createContext({
    window, document, URLSearchParams, localStorage: { getItem: storage }, matchMedia: () => ({ matches: false }),
  });
  if (runHead) vm.runInContext(scripts[0]!, context); // actual first inline script in editor.html
  if (runPalette) vm.runInContext(scripts[1]!, context); // actual stored-palette script
  const ordinary = vi.fn(async () => undefined);
  const boot = () => bootEditorEntry({
    location: window.location, root: root as unknown as HTMLElement, history,
    status: status as unknown as HTMLElement, close: close as unknown as HTMLElement, document: document as unknown as Document, ordinary,
  });
  return { root, status, close, policy, storage, replaceState, ordinary, boot, get location() { return location; } };
}

describe('disabled Live Share actual editor entry and early fragment gate', () => {
  it.each([
    ['/editor.html?live=1' + secretLink, 'disabled', '/editor.html?live=1'],
    ['/editor.html?live=1#live=malformed', 'disabled', '/editor.html?live=1'],
    ['/editor.html?live=1', 'missing', '/editor.html?live=1'],
    ['/editor.html' + secretLink, 'invalid', '/editor.html?live=1'],
    ['/editor.html?live=1&mode=view' + secretLink, 'invalid', '/editor.html?live=1'],
    ['/nested/editor.html?live=1' + secretLink, 'disabled', '/nested/editor.html?live=1'],
    ['/editor?live=1' + secretLink, 'invalid', '/editor.html?live=1'],
  ])('scrubs before any storage or application boot: %s', async (url, result, sanitized) => {
    const f = actualHead(url);
    expect(f.replaceState).toHaveBeenCalledExactlyOnceWith(null, '', sanitized);
    expect(f.location.hash).toBe('');
    expect(f.storage).not.toHaveBeenCalled();
    expect(f.policy).toEqual([{ name: 'referrer', content: 'no-referrer' }]);
    expect(await f.boot()).toBe(result);
    expect(f.root.dataset).toEqual({ liveBoot: result });
    expect(f.ordinary).not.toHaveBeenCalled();
    expect(f.replaceState).toHaveBeenCalledTimes(1); // never stores/reinstates raw fragment
    expect(JSON.stringify([f.root, f.status, f.policy])).not.toContain(secretLink);
  });

  it('cannot start ordinary editor when history scrub fails; no navigation link offered', async () => {
    const f = actualHead('/editor.html?live=1' + secretLink, true);
    expect(f.storage).not.toHaveBeenCalled();
    expect(await f.boot()).toBe('scrub_failed');
    expect(f.ordinary).not.toHaveBeenCalled();
    expect(f.close.hidden).toBe(true);
    expect(f.status.textContent).toContain('Close this window');
    expect(f.status.textContent).not.toContain(secretLink);
  });

  it('module fallback fails closed even if early inline execution is blocked', async () => {
    const f = actualHead('/editor.html?live=1' + secretLink, false, false);
    expect(await f.boot()).toBe('disabled');
    expect(f.location.hash).toBe('');
    expect(f.ordinary).not.toHaveBeenCalled();
    expect(f.root.dataset).toEqual({ liveBoot: 'disabled' });
    expect(f.policy).toEqual([{ name: 'referrer', content: 'no-referrer' }]);
  });

  it.each([true, 'noop'] as const)('module fallback verifies actual history replacement (%s)', async deny => {
    const f = actualHead('/editor.html?live=1' + secretLink, deny, false, false);
    expect(await f.boot()).toBe('scrub_failed');
    expect(f.location.hash).toBe(secretLink);
    expect(f.ordinary).not.toHaveBeenCalled(); expect(f.close.hidden).toBe(true);
  });

  it('if only the early inline script is blocked the palette still does not read storage and fallback sets no-referrer', async () => {
    const f = actualHead('/editor.html?live=1' + secretLink, false, false, true);
    expect(f.storage).not.toHaveBeenCalled();
    expect(f.policy).toEqual([]);
    expect(await f.boot()).toBe('disabled');
    expect(f.policy).toEqual([{ name: 'referrer', content: 'no-referrer' }]);
    expect(f.ordinary).not.toHaveBeenCalled();
  });

  it.each(['/editor.html', '/editor.html?mode=view&doc=abc', '/editor.html?window=main&embed=1', '/editor.html#ordinary-position'])('ordinary route unchanged %s', async url => {
    const f = actualHead(url);
    expect(f.replaceState).not.toHaveBeenCalled();
    expect(f.storage).toHaveBeenCalled();
    expect(f.policy).toEqual([]);
    expect(await f.boot()).toBe('ordinary');
    expect(f.ordinary).toHaveBeenCalledTimes(1);
    expect(f.root.dataset.liveBoot).toBeUndefined();
    expect(f.location.href).toBe(new URL(url, base).href);
  });

  it('entry markup keeps status hidden for ordinary routes and uses only the guarded module', () => {
    expect(html).toContain('id="live-boot-status" aria-labelledby="live-boot-title"');
    expect(html).toContain('role="status" aria-live="polite"');
    expect(html).toContain('#live-boot-status {\n        display: none;');
    expect(html).toContain('html[data-live-boot]:not([data-live-mounted]) body > :not(#live-boot-status)');
    expect(html).toContain('html[data-live-boot="missing"][data-live-owner-sign-in="1"]:not([data-live-mounted])');
    expect(html).toContain('.confirm-backdrop:has(#account-sign-in-email, #account-sign-in-code)');
    expect(html).toContain('src="/src/editor-entry.ts"');
    expect(html).not.toContain('src="/src/main.ts"');
  });
});
