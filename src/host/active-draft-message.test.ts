import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listenForActiveDraft, parseActiveDraftMessage } from './active-draft-message';

const origin = 'https://typebridge.test';
const message = { type: 'typebridge-active-draft', windowId: 'main', documentId: 'doc-1' };

it('parses only complete active-draft messages', () => {
  expect(parseActiveDraftMessage({ ...message, title: 'Plan' })).toEqual({ windowId: 'main', documentId: 'doc-1', title: 'Plan' });
  expect(parseActiveDraftMessage({ ...message, title: 5 })).toEqual({ windowId: 'main', documentId: 'doc-1' });
  for (const other of [null, undefined, 'text', {}, { ...message, type: 'other' }, { ...message, documentId: undefined }, { ...message, windowId: 1 }]) {
    expect(parseActiveDraftMessage(other)).toBeUndefined();
  }
});

let host: EventTarget;
let calls: string[];
const post = (data: unknown, from = origin) => { host.dispatchEvent(Object.assign(new Event('message'), { data, origin: from })); };
const listen = (accepted = true) => listenForActiveDraft({
  arrangement: { has: id => id === 'main', setDocument: (id, documentId) => { calls.push(`${id} shows ${documentId}`); } },
  shells: { get: () => undefined },
  persistence: { acceptDocument: () => accepted, save: () => { calls.push('save'); } },
});
beforeEach(() => {
  calls = [];
  host = Object.assign(new EventTarget(), { location: { origin } });
  vi.stubGlobal('window', host);
});
afterEach(() => { vi.unstubAllGlobals(); });

it('keeps the document of an open window, until it stops listening', () => {
  const stop = listen();
  post(message);
  expect(calls).toEqual(['main shows doc-1', 'save']);
  stop();
  post(message);
  expect(calls).toHaveLength(2);
});

it('ignores other origins, unknown windows and a document erased there', () => {
  const stop = listen();
  post(message, 'https://elsewhere.test');
  post({ ...message, windowId: 'w9' });
  stop();
  listen(false);
  post(message);
  expect(calls).toEqual([]);
});
