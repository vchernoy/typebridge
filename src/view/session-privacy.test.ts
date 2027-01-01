import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StatusLine } from '../ui/status-line';
import { createEditorState } from './editor-state';
import { createSessionPrivacy } from './session-privacy';

beforeEach(() => { vi.stubGlobal('localStorage', { getItem: () => null }); });
afterEach(() => { vi.unstubAllGlobals(); });

/** Private session turned off: what the shown document does next, in order. */
async function turnOff({ autosaveOn = true, canSave = true, dirty = false }): Promise<string[]> {
  const events: string[] = [];
  const note = (event: string) => () => { events.push(event); };
  const status = { showSaveState: note('save state'), clearNotices: note('clear notices'), showSaving: note('saving') } as unknown as StatusLine;
  const session = createSessionPrivacy(createEditorState(), status, {
    control: {
      checked: () => autosaveOn, setChecked: note('check'), lock: note('lock'), refocus: note('focus'),
      syncPrivateMarker: note('marker'), mirrorFromDocument: note('mirror'), announce: text => { events.push(text); },
    },
    transition: { active: () => false, begin: () => { events.push('begin'); }, queueSession: note('queue') },
    writable: { forget: note('forget'), note: note('note'), take: () => { throw new Error('no last save'); } },
    workspace: { dirty: () => dirty },
    canSave: () => canSave,
    controlBlocked: () => false,
    journalEdit: note('journal'),
    persist: async () => { events.push('persist'); return { saved: true, conflict: false }; },
    persistLastBeforePrivate: async () => { throw new Error('no last save'); },
    saver: { cancel: note('cancel'), inFlight: () => undefined, drainChanges: async () => undefined },
    abandonChangeRun: note('abandon'),
    syncAutosaveControl: note('sync control'),
    finish: () => { events.push('finish'); },
  });
  await session.applySessionChange(false);
  return events;
}

it('saves what was typed in Private session once the document may be saved again', async () => {
  expect(await turnOff({ dirty: true })).toEqual(['begin', 'mirror', 'forget', 'note', 'clear notices', 'saving', 'journal', 'persist', 'finish']);
  expect(await turnOff({})).toEqual(['begin', 'mirror', 'forget', 'note', 'clear notices', 'Autosave on', 'finish']);
});

it('saves nothing of a private document, or where this window cannot save', async () => {
  expect(await turnOff({ autosaveOn: false, dirty: true })).toEqual(['begin', 'mirror', 'forget', 'save state', 'finish']);
  expect(await turnOff({ canSave: false, dirty: true })).toEqual(['begin', 'mirror', 'forget', 'note', 'save state', 'finish']);
});
