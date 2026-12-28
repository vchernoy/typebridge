import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { receiveOwnerWindow, reserveOwnerWindow } from './live-owner-window';
import type { OwnerLaunchDescriptor } from './live-owner-descriptor';

const origin = 'https://typebridge.net';
const descriptor: OwnerLaunchDescriptor = {
  identity: { id: 'a'.repeat(32), generation: 'b'.repeat(32), commitId: 'c'.repeat(32), revision: 2, epoch: 1 },
  originalId: 'original-private-id', keyId: 'mk_synthetic-test-key-id', mode: 'edit',
};

function pair() {
  const messages: { target: 'child' | 'parent'; data: unknown; targetOrigin: string }[] = [];
  const event = (target: EventTarget, source: unknown, data: unknown, from = origin) => {
    const e = new Event('message'); Object.assign(e, { origin: from, source, data }); target.dispatchEvent(e);
  };
  const parent = new EventTarget(), child = new EventTarget();
  const parentPeer = { closed: false, close: vi.fn(), postMessage(data: unknown, targetOrigin: string) {
    messages.push({ target: 'parent', data: structuredClone(data), targetOrigin }); queueMicrotask(() => event(parent, childPeer, data));
  } };
  const childPeer = { closed: false, close: vi.fn(() => { childPeer.closed = true; }), postMessage(data: unknown, targetOrigin: string) {
    messages.push({ target: 'child', data: structuredClone(data), targetOrigin }); queueMicrotask(() => event(child, parentPeer, data));
  } };
  const opener = Object.assign(parent, { location: new URL(origin), open: vi.fn(() => childPeer) }) as unknown as Parameters<typeof reserveOwnerWindow>[0];
  const receiver = Object.assign(child, { location: new URL('/editor.html?live=1', origin), opener: parentPeer, self: child, top: child }) as unknown as Parameters<typeof receiveOwnerWindow>[0];
  return { opener, receiver, childPeer, parentPeer, messages, event, parent, child };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('disabled owner window non-authorizing one-shot descriptor', () => {
  it('reserves synchronously, exact-origin child accepts one descriptor, opener dropped before ack', async () => {
    const f = pair(), life = new AbortController();
    const popup = reserveOwnerWindow(f.opener, { enabled: () => true, signal: life.signal })!;
    expect(f.opener.open).toHaveBeenCalledExactlyOnceWith(origin + '/editor.html?live=1', '_blank');
    expect(f.messages).toEqual([]);
    const receiving = receiveOwnerWindow(f.receiver, { enabled: () => true, signal: new AbortController().signal, isolated: () => true });
    const sent = popup.handoff(descriptor);
    await vi.advanceTimersByTimeAsync(0);
    expect(await receiving).toEqual(descriptor); expect(await sent).toBe(true);
    expect(f.receiver.opener).toBeNull();
    expect(f.messages.map(m => m.target)).toEqual(['parent', 'child', 'parent']);
    expect(f.messages.every(m => m.targetOrigin === origin)).toBe(true);
    expect(f.messages[1]?.data).toMatchObject({ descriptor });
    expect(await popup.handoff(descriptor)).toBe(false);
    life.abort(); expect(f.childPeer.close).not.toHaveBeenCalled();
  });

  it('rejects wrong origin/source/replay and disables pre-send without leaking descriptor', async () => {
    const f = pair(); let enabled = true;
    const popup = reserveOwnerWindow(f.opener, { enabled: () => enabled, signal: new AbortController().signal })!;
    const sent = popup.handoff(descriptor);
    f.event(f.parent, f.childPeer, { type: 'typebridge-owner-live-ready-v1', nonce: 'a'.repeat(32) }, 'https://evil.test');
    f.event(f.parent, {}, { type: 'typebridge-owner-live-ready-v1', nonce: 'a'.repeat(32) });
    expect(f.messages).toEqual([]);
    enabled = false;
    f.event(f.parent, f.childPeer, { type: 'typebridge-owner-live-ready-v1', nonce: 'a'.repeat(32) });
    expect(await sent).toBe(false); expect(f.messages).toEqual([]); expect(f.childPeer.close).toHaveBeenCalledOnce();
  });

  it('extra secret fields rejected and timeout closes unclaimed empty child', async () => {
    const f = pair(), popup = reserveOwnerWindow(f.opener, { enabled: () => true, signal: new AbortController().signal })!;
    expect(await popup.handoff({ ...descriptor, masterKey: 'never send' } as OwnerLaunchDescriptor)).toBe(false);
    expect(f.messages).toEqual([]);
    const g = pair(), pending = reserveOwnerWindow(g.opener, { enabled: () => true, signal: new AbortController().signal })!;
    const sent = pending.handoff(descriptor);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await sent).toBe(false); expect(g.childPeer.close).toHaveBeenCalledOnce();
    expect(g.messages).toEqual([]);
  });
});
