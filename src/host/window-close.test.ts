import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWindowArrangement } from './window-arrangement';
import { createWindowClose, forgetWindowSession, type CloseHooks } from './window-close';
import type { WindowShell } from './window-shell';

const names = new Map<HTMLIFrameElement, string>();
let calls: string[];

function harness(ids: string[], hooks: Partial<CloseHooks> = {}, readyState = 'complete') {
  const arrangement = createWindowArrangement(() => ({ width: 1000, height: 700 }));
  arrangement.start(ids.map((id, i) => ({ id, x: i * 100, y: 0, w: 400, h: 300, z: i + 1 })));
  const page = new Map(ids.map(id => {
    const frame = { contentDocument: { readyState } } as HTMLIFrameElement;
    names.set(frame, id);
    return [id, { frame } as WindowShell];
  }));
  const call = (name: string) => () => { calls.push(name); };
  const closer = createWindowClose({
    hooks: {
      prepareClose: async () => true,
      cancelClose: frame => { calls.push(`cancel ${names.get(frame)}`); },
      ...hooks,
    },
    arrangement,
    shells: { get: id => page.get(id), place: () => undefined, remove: id => { calls.push(`remove ${id}`); page.delete(id); } },
    chrome: {
      returnFocusChrome: call('return chrome'), showMode: () => undefined,
      syncEmbeddedFocus: on => { calls.push(`focus ${on}`); }, syncToolbar: () => undefined,
    },
    actions: { markActive: id => { calls.push(`active ${id}`); arrangement.setActive(id); } },
    persistence: { save: call('save') },
  });
  return { arrangement, page, closer };
}

beforeEach(() => {
  calls = [];
  vi.stubGlobal('sessionStorage', { length: 0, key: () => null, removeItem: () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('closing a window', () => {
  it('removes it, activates the frontmost remaining one and saves', async () => {
    const { arrangement, closer } = harness(['main', 'w2', 'w3']);
    arrangement.setActive('main');
    expect(await closer.close('main')).toBe(true);
    expect(calls).toEqual(['remove main', 'active w3', 'save']);
    expect(closer.inProgress('main')).toBe(false);
  });

  it('never closes the last window, nor one whose editor refuses or is still loading', async () => {
    expect(await harness(['main']).closer.close('main')).toBe(false);
    expect(await harness(['main', 'w2'], { prepareClose: async () => false }).closer.close('w2')).toBe(false);
    expect(await harness(['main', 'w2'], {}, 'loading').closer.close('w2')).toBe(false);
    expect(calls).toEqual([]);
  });

  it('ignores a second close of the same window', async () => {
    const prepareClose = vi.fn(async () => true);
    const { closer } = harness(['main', 'w2', 'w3'], { prepareClose });
    const first = closer.close('w2');
    expect(closer.inProgress('w2')).toBe(true);
    expect(await closer.close('w2')).toBe(false);
    expect(await first).toBe(true);
    expect(prepareClose).toHaveBeenCalledTimes(1);
  });

  it('keeps one window when both of a pair close at once, and thaws its editor (#254)', async () => {
    let finish = (): void => undefined;
    const commitClose = () => new Promise<void>(resolve => { finish = resolve; });
    const { arrangement, closer } = harness(['main', 'w2'], { commitClose });
    const both = [closer.close('main'), closer.close('w2')];
    expect(await both[1]).toBe(false);
    expect(calls).toEqual(['cancel w2']);
    finish();
    expect(await both[0]).toBe(true);
    expect(arrangement.windows().map(win => win.id)).toEqual(['w2']);
  });

  it('puts the window back and thaws it when the commit fails', async () => {
    const { arrangement, closer } = harness(['main', 'w2'], { commitClose: async () => { throw new Error('cleanup failed'); } });
    await expect(closer.close('w2')).rejects.toThrow('cleanup failed');
    expect(calls).toEqual(['cancel w2']);
    expect(arrangement.has('w2')).toBe(true);
    expect(closer.inProgress('w2')).toBe(false);
  });

  it('leaves Focus with its window, after the toolbar\'s nodes left the title bar', async () => {
    const { arrangement, closer } = harness(['main', 'w2']);
    arrangement.enterFocus('w2');
    arrangement.fillWithActive();
    expect(await closer.close('w2')).toBe(true);
    expect(calls).toEqual(['return chrome', 'remove w2', 'focus false', 'active main', 'save']);
    expect(arrangement.hostFocus()).toBe(false);
  });

  it('stays in Focus when another window closes', async () => {
    const { arrangement, closer } = harness(['main', 'w2']);
    arrangement.enterFocus('main');
    expect(await closer.close('w2')).toBe(true);
    expect(calls).toEqual(['remove w2', 'save']);
    expect(arrangement.hostFocus()).toBe(true);
  });
});

it('forgets only the closed window\'s session keys', () => {
  const data = new Map([
    'typebridge.activeDraft.v1::w:w2', 'typebridge.pendingDraft.v1::w:w2', 'typebridge.writingPosition.v1.w:w2.doc-1',
    'typebridge.activeDraft.v1::w:main', 'typebridge.writingPosition.v1.w:main.doc-1', 'other',
  ].map(key => [key, 'x']));
  forgetWindowSession('w2', {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (key: string) => { data.delete(key); },
  } as unknown as Storage);
  expect([...data.keys()]).toEqual(['typebridge.activeDraft.v1::w:main', 'typebridge.writingPosition.v1.w:main.doc-1', 'other']);
});
