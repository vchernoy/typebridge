import { expect, it, vi } from 'vitest';
import type { LiveMode } from '../view/live-document-session';
import { createOwnerWindowOpener, type OpenOwner } from './live-owner-open-window';
import { liveIdentity, testLifetime } from './live-owner-test-fixtures';

const A = liveIdentity('a');

function setup({ role = 'edit', popup = true, handoff = async () => true, inspect, openOwner }: {
  role?: LiveMode | null; popup?: boolean; handoff?: () => Promise<boolean>; inspect?: () => void; openOwner?: OpenOwner;
} = {}) {
  const life = testLifetime(), events: string[] = [];
  const reserved = { handoff: vi.fn(async () => { events.push('handoff'); return handoff(); }), cancel: () => { events.push('cancel'); } };
  const open = createOwnerWindowOpener({
    originalId: 'original', keyId: 'key', lifetime: life,
    inspection: { revision: async () => {
      events.push('inspect');
      inspect?.();
      return { role, reviewed: { identity: A, originalId: 'original', keyId: 'key', grantPresent: role !== null, content: { title: '', text: '', format: 'plain' } } };
    } },
    prepareOwnerWindow: openOwner ? undefined : options => { events.push(`reserve ${options.enabled()}`); return popup ? reserved : undefined; },
    openOwner, tell: text => { events.push(text); },
  });
  return { life, events, reserved, open };
}

it('reserves the window within the press, and hands over the copy without a link', async () => {
  const { events, open, reserved } = setup();
  const opening = open('view');
  expect(events).toEqual(['reserve true', 'inspect']);
  await opening;
  expect(reserved.handoff).toHaveBeenCalledWith({ identity: A, originalId: 'original', keyId: 'key', mode: 'view' });
  expect(events.slice(2)).toEqual(['handoff', expect.stringMatching(/^Owner window ready/)]);
});

it('reads nothing when the browser blocks the window', async () => {
  const { events, open } = setup({ popup: false });
  await open('edit');
  expect(events).toEqual(['reserve true', 'Owner window could not be opened. Allow the popup and try again.']);
});

it.each([
  ['there is no active link', { role: null }, 'The link is closed or expired. Reissue it before opening an active owner window.'],
  ['the window does not take the copy', { handoff: async () => false }, 'Owner window handoff could not be confirmed. Try again.'],
])('closes the reserved window when %s', async (_name, options, text) => {
  const { events, open } = setup(options);
  await open('edit');
  expect(events.slice(-2)).toEqual([text, 'cancel']);
});

it('closes the reserved window when the reading or the handoff fails, or the controls end', async () => {
  const fail = () => { throw new Error('failed'); };
  for (const options of [{ inspect: fail }, { handoff: fail }]) {
    const { events, open } = setup(options);
    await expect(open('edit')).rejects.toThrow('failed');
    expect(events.at(-1)).toBe('cancel');
  }
  const late = setup({ inspect: () => late.life.end() });
  await expect(late.open('edit')).rejects.toThrow('ended');
  expect(late.events).toEqual(['reserve true', 'inspect', 'cancel']);
});

it('opens the copy directly where no window can be reserved', async () => {
  const openOwner = vi.fn<OpenOwner>().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const { life, events, open } = setup({ openOwner });
  await open('edit');
  await open('view');
  expect(openOwner.mock.calls).toEqual([[A, 'edit', life.signal], [A, 'view', life.signal]]);
  expect(events).toEqual(['inspect', 'Owner Edit window opened.', 'inspect', 'Owner window could not be opened.']);
});
