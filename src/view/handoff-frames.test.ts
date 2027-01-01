import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FocusHandoffHooks } from './handoff';
import { exposeHandoffHooks, notifyPeersComplete, requestSameOriginYield } from './handoff-frames';

const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
const request = { documentId: DOC, fromInstanceId: 'reader-1', requestId: 'req-1' };

/** This window in a host page beside `peers`; a peer that is an Error stands for a cross-origin frame. */
function stubTab(...peers: (FocusHandoffHooks | Error)[]): FocusHandoffHooks {
  const self = {} as Window & FocusHandoffHooks;
  const frames = { length: peers.length + 1, 0: self };
  peers.forEach((peer, index) => {
    Object.defineProperty(frames, index + 1, { get: () => { if (peer instanceof Error) throw peer; return peer; } });
  });
  Object.defineProperty(self, 'parent', { value: { frames } });
  vi.stubGlobal('window', self);
  return self;
}
const owner = (hooks: FocusHandoffHooks = {}): FocusHandoffHooks => ({
  __typebridgeOwnsDocument: documentId => documentId === DOC,
  __typebridgeYieldForHandoff: async () => ({ status: 'released' }),
  __typebridgeHandoffComplete: vi.fn(),
  ...hooks,
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('requestSameOriginYield', () => {
  it('asks the window that edits the document, and no other', async () => {
    const other = owner({ __typebridgeOwnsDocument: () => false, __typebridgeYieldForHandoff: vi.fn() });
    const asked = vi.fn(async () => ({ status: 'refused', reason: 'ime' } as const));
    stubTab(new Error('cross-origin'), {}, other, owner({ __typebridgeYieldForHandoff: asked }));
    await expect(requestSameOriginYield(request)).resolves.toEqual({ status: 'refused', reason: 'ime' });
    expect(asked).toHaveBeenCalledExactlyOnceWith(request);
    expect(other.__typebridgeYieldForHandoff).not.toHaveBeenCalled();
  });

  it('goes on to the next window when one throws or is not ready', async () => {
    stubTab(
      owner({ __typebridgeOwnsDocument: () => { throw new Error('unloading'); } }),
      owner({ __typebridgeYieldForHandoff: async () => { throw new Error('unloading'); } }),
      owner({ __typebridgeYieldForHandoff: undefined }),
      owner(),
    );
    await expect(requestSameOriginYield(request)).resolves.toEqual({ status: 'released' });
  });

  it('finds no owner in a tab of its own, or in a page it may not look at', async () => {
    const self = {} as Window;
    Object.defineProperty(self, 'parent', { value: self });
    vi.stubGlobal('window', self);
    await expect(requestSameOriginYield(request)).resolves.toBeUndefined();

    vi.stubGlobal('window', { parent: { get frames() { throw new Error('cross-origin'); } } });
    await expect(requestSameOriginYield(request)).resolves.toBeUndefined();
  });
});

it('notifyPeersComplete tells every other window, also after one that throws', () => {
  const gone = owner({ __typebridgeHandoffComplete: () => { throw new Error('gone'); } });
  const peer = owner();
  const self = stubTab(gone, {}, peer);
  self.__typebridgeHandoffComplete = vi.fn();
  notifyPeersComplete('req-1', true);
  expect(peer.__typebridgeHandoffComplete).toHaveBeenCalledExactlyOnceWith('req-1', true);
  expect(self.__typebridgeHandoffComplete).not.toHaveBeenCalled();
});

it('exposeHandoffHooks takes away only the hooks it set', () => {
  const self = stubTab();
  const removeFirst = exposeHandoffHooks(owner());
  const second = owner();
  const removeSecond = exposeHandoffHooks(second);
  removeFirst();
  expect(self).toMatchObject(second);
  removeSecond();
  expect(Object.keys(self)).toEqual([]);
});
