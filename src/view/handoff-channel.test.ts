import { afterEach, describe, expect, it, vi } from 'vitest';
import { HANDOFF_CHANNEL, type HandoffMessage } from './handoff';
import { openHandoffChannel } from './handoff-channel';

const DOC = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
const complete = { type: 'handoff-complete', documentId: DOC, requestId: 'req-1', ok: false } as const;

function fakeChannel() {
  const listeners = new Set<(event: MessageEvent) => void>();
  return {
    postMessage: vi.fn(),
    addEventListener: (_type: string, listener: (event: MessageEvent) => void) => { listeners.add(listener); },
    removeEventListener: (_type: string, listener: (event: MessageEvent) => void) => { listeners.delete(listener); },
    close: vi.fn(),
    deliver: (data: unknown) => { for (const listener of listeners) listener({ data } as MessageEvent); },
  };
}
const asChannel = (channel: ReturnType<typeof fakeChannel>) => channel as unknown as BroadcastChannel;

afterEach(() => { vi.unstubAllGlobals(); });

describe('openHandoffChannel', () => {
  it('sends a message with the protocol version and the time', () => {
    const fake = fakeChannel();
    vi.spyOn(Date, 'now').mockReturnValueOnce(1234);
    openHandoffChannel(asChannel(fake)).post(complete);
    expect(fake.postMessage).toHaveBeenCalledExactlyOnceWith({ v: 1, at: 1234, ...complete });
  });

  it('passes on valid messages only, until it is told to stop', () => {
    const fake = fakeChannel();
    const received: HandoffMessage[] = [];
    const stop = openHandoffChannel(asChannel(fake)).listen(message => { received.push(message); });
    const valid = { v: 1, at: 5, ...complete };
    fake.deliver({ ...valid, v: 2 });
    fake.deliver('handoff-complete');
    fake.deliver({ ...valid, text: 'never read' });
    expect(received).toEqual([valid]);
    stop();
    fake.deliver(valid);
    expect(received).toHaveLength(1);
  });

  it('ignores a channel that is already closed', () => {
    const fake = fakeChannel();
    const closed = () => { throw new DOMException('closed', 'InvalidStateError'); };
    fake.postMessage.mockImplementation(closed);
    fake.close.mockImplementation(closed);
    const channel = openHandoffChannel(asChannel(fake));
    expect(() => { channel.post(complete); channel.close(); }).not.toThrow();
  });

  it('opens the shared channel when none is given', () => {
    const names: string[] = [];
    vi.stubGlobal('BroadcastChannel', class { constructor(name: string) { names.push(name); } });
    openHandoffChannel(undefined);
    expect(names).toEqual([HANDOFF_CHANNEL]);
  });

  it.each([
    ['is turned off', null, undefined],
    ['is missing in this browser', undefined, undefined],
    ['is refused by this browser', undefined, class { constructor() { throw new Error('denied'); } }],
  ])('does nothing when BroadcastChannel %s', (_name, existing, constructor) => {
    vi.stubGlobal('BroadcastChannel', constructor);
    const channel = openHandoffChannel(existing);
    expect(() => {
      const stop = channel.listen(() => undefined);
      channel.post(complete);
      stop();
      channel.close();
    }).not.toThrow();
  });
});
