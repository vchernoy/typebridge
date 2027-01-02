import { expect, it } from 'vitest';
import type { AccountState } from '../account/account';
import type { Unlocked } from '../account/session';
import { unlockStamp } from '../account/unlock-identity';
import { createLiveOwnerLifetime } from './live-owner-lifetime';

const newUnlock = (): Unlocked => ({ masterKey: {} as CryptoKey, keyId: 'key' });

function setup() {
  const events: string[] = [], listeners = new Set<(state: AccountState) => void>(), page = new AbortController();
  const account = {
    unlocked: newUnlock() as Unlocked | null,
    use: () => { events.push('use'); return account.unlocked; },
    onChange: (listener: (state: AccountState) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  const state = { enabled: true };
  const lifetime = createLiveOwnerLifetime({
    account, unlock: unlockStamp(account.unlocked)!, enabled: () => state.enabled, signal: page.signal,
    forget: () => { events.push('forget'); }, remove: () => { events.push('remove'); },
  });
  lifetime.signal.addEventListener('abort', () => { events.push('abort'); });
  const unlockAs = (unlocked: Unlocked | null) => {
    account.unlocked = unlocked;
    for (const listener of listeners) listener({ kind: unlocked ? 'unlocked' : 'locked', methods: [] });
  };
  return { events, listeners, page, account, state, unlockAs, ...lifetime };
}

it.each([
  ['the owner closes them', (s: ReturnType<typeof setup>) => s.end()],
  ['their page goes away', (s: ReturnType<typeof setup>) => s.page.abort()],
  ['the account is locked', (s: ReturnType<typeof setup>) => s.unlockAs(null)],
  ['the same account is unlocked anew', (s: ReturnType<typeof setup>) => s.unlockAs(newUnlock())],
])('ends once when %s: forgets the link, then aborts, then leaves the page', (_name, happen) => {
  const controls = setup();
  expect(controls.start()).toBe(true);
  controls.ensure();
  happen(controls);
  controls.end();
  controls.page.abort();
  expect(controls.events).toEqual(['forget', 'abort', 'remove']);
  expect(controls.active()).toBe(false);
  expect(controls.ensure).toThrow('Owner controls unavailable');
  expect(controls.listeners.size).toBe(0);
});

it('goes on while the account only tells of another change', () => {
  const controls = setup();
  controls.start();
  controls.unlockAs(controls.account.unlocked);
  expect(controls.active()).toBe(true);
  expect(controls.events).toEqual([]);
});

it('is paused, not ended, while the feature is disabled', () => {
  const controls = setup();
  controls.start();
  controls.state.enabled = false;
  expect(controls.active()).toBe(false);
  expect(controls.ensure).toThrow();
  controls.state.enabled = true;
  expect(controls.active()).toBe(true);
  expect(controls.events).toEqual([]);
});

it('does not start when it is over already', () => {
  const controls = setup();
  controls.account.unlocked = null;
  expect(controls.start()).toBe(false);
  expect(controls.events).toEqual(['forget', 'abort', 'remove']);
  expect(controls.listeners.size).toBe(0);
});

it('renews the idle lock only when asked, and refuses another unlock', () => {
  const controls = setup();
  controls.start();
  controls.active();
  expect(controls.events).toEqual([]);
  expect(controls.use()).toBe(true);
  controls.account.unlocked = newUnlock();
  expect(controls.use()).toBe(false);
  expect(controls.events).toEqual(['use', 'use']);
});
