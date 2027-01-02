import { expect, it } from 'vitest';
import type { ConfirmChoiceOptions } from './confirm-dialog';
import { createLiveOwnerActionGate } from './live-owner-action-gate';
import { testLifetime } from './live-owner-test-fixtures';

function setup(answer: () => Promise<boolean> = async () => true) {
  const events: string[] = [], asked: ConfirmChoiceOptions[] = [], restored: unknown[] = [], life = testLifetime(), state = { sameUnlock: true };
  const gate = createLiveOwnerActionGate({
    lifetime: { ...life, use: () => { events.push('use'); return state.sameUnlock; } },
    confirm: options => { asked.push(options); return answer(); },
    tell: text => { events.push(`tell ${text}`); },
    refresh: () => { events.push(gate.busy() ? 'busy' : 'ready'); },
    restoreFocus: pressed => { restored.push([pressed, events.at(-1)]); },
  });
  return { events, asked, restored, life, state, opener: { disabled: false } as HTMLButtonElement, ...gate };
}
const turn = () => new Promise(resolve => setTimeout(resolve));

it('runs one action at a time, within the press', async () => {
  const { events, run, opener } = setup();
  let finish!: () => void;
  run(opener, async pressed => { events.push(pressed === opener ? 'action' : 'wrong'); await new Promise<void>(resolve => { finish = resolve; }); });
  expect(events).toEqual(['use', 'busy', 'action']);
  run(opener, async () => { events.push('second'); });
  finish();
  await turn();
  expect(events).toEqual(['use', 'busy', 'action', 'ready']);
  run(opener, async () => { events.push('third'); });
  await turn();
  expect(events.slice(4)).toEqual(['use', 'busy', 'third', 'ready']);
});

it('counts as no use of the account when the press can do nothing', () => {
  const { events, run, opener, life, state } = setup();
  run({ disabled: true } as HTMLButtonElement, async () => { events.push('disabled'); });
  expect(events).toEqual([]);
  state.sameUnlock = false;
  run(opener, async () => { events.push('another unlock'); });
  expect(events).toEqual(['use']);
  life.end();
  run(opener, async () => { events.push('ended'); });
  expect(events).toEqual(['use']);
});

it('never shows the text of an error, and can be used again after it', async () => {
  const { events, run, opener } = setup();
  run(opener, async () => { throw new Error('https://site.test/editor.html#live=1.key'); });
  await turn();
  expect(events).toEqual(['use', 'busy', 'tell Could not confirm this owner action. Review the current saved state before trying again.', 'ready']);
});

it('restores the focus once the controls can be used again, however the action ended, but not after their end (#806)', async () => {
  const { run, opener, restored, life } = setup();
  for (const action of [async () => undefined, async () => { throw new Error('failed'); }]) {
    run(opener, action);
    expect(restored).toEqual([]);
    await turn();
    expect(restored.splice(0)).toEqual([[opener, 'ready']]);
  }
  run(opener, async () => { life.end(); });
  await turn();
  expect(restored).toEqual([]);
});

it('asks with the pressed button as the place to return to, and ends the question with the controls', async () => {
  const { ask, asked, opener, life } = setup();
  expect(await ask(opener, 'Revoke?', 'For everyone.', 'Revoke')).toBe(true);
  expect(asked[0]).toEqual({ title: 'Revoke?', message: 'For everyone.', confirmLabel: 'Revoke', cancelLabel: 'Cancel', returnFocus: opener, signal: life.signal });
});

it('takes neither a refusal nor an answer after the end as consent, and asks nothing then', async () => {
  expect(await setup(async () => false).ask({} as HTMLElement, '', '', '')).toBe(false);
  let answer!: (yes: boolean) => void;
  const { ask, asked, life } = setup(() => new Promise(resolve => { answer = resolve; }));
  const consent = ask({} as HTMLElement, '', '', '');
  life.end();
  answer(true);
  expect(await consent).toBe(false);
  await expect(ask({} as HTMLElement, '', '', '')).rejects.toThrow();
  expect(asked).toHaveLength(1);
});
