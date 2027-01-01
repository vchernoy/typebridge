import { beforeEach, describe, expect, it } from 'vitest';
import { createWindowArrangement } from './window-arrangement';
import { createWindowDocuments, type WindowDocumentsDeps } from './window-documents';
import type { WindowShell } from './window-shell';

type Editor = { stored?: string; title?: string };
let calls: string[];

function harness(windows: Record<string, { documentId?: string; editor?: Editor; titleBar?: string }>, over: Partial<WindowDocumentsDeps> = {}) {
  const arrangement = createWindowArrangement(() => ({ width: 1000, height: 700 }));
  arrangement.start(Object.entries(windows).map(([id, { documentId }], i) => ({ id, x: 0, y: 0, w: 400, h: 300, z: i + 1, documentId })));
  const shells = new Map(Object.entries(windows).map(([id, { editor, titleBar }]) => [id, {
    element: { isConnected: true },
    frame: {
      isConnected: true,
      contentWindow: { __typebridgeStoredDocumentId: () => editor?.stored, __typebridgeGetTitle: () => editor?.title ?? '' },
    },
    titleField: { title: { value: titleBar ?? '' } },
  } as unknown as WindowShell]));
  const documents = createWindowDocuments({
    arrangement,
    shells: { get: id => shells.get(id) },
    actions: {
      activate: id => { calls.push(`activate ${id}`); },
      show: id => { calls.push(`show ${id}`); },
      setHostFocus: on => { calls.push(`focus ${on}`); arrangement.leaveFocus(); },
    },
    probeDocumentId: id => windows[id]?.editor?.stored,
    load: (id, documentId) => { calls.push(`load ${documentId} in ${id}`); },
    addWindow: documentId => { calls.push(`add ${documentId}`); return 'w9'; },
    save: () => { calls.push('save'); },
    unavailable: () => false,
    closing: () => false,
    ...over,
  });
  return { arrangement, documents, windowOf: (id: string) => shells.get(id)!.frame.contentWindow! };
}
beforeEach(() => { calls = []; });

describe('openDocument', () => {
  it('activates the window that shows the document now, not the one that used to', () => {
    const { documents } = harness({ main: { documentId: 'doc-1', editor: { stored: 'doc-2' } }, w2: { editor: { stored: 'doc-1' } } });
    expect(documents.openDocument('doc-1')).toBe('shown');
    expect(calls).toEqual(['activate w2']);
  });

  it('loads it in the first window while that has no document yet', () => {
    const { arrangement, documents } = harness({ main: {} });
    expect(documents.openDocument('doc-1')).toBe('shown');
    expect(calls).toEqual(['load doc-1 in main', 'activate main', 'save']);
    expect(arrangement.find('main')?.documentId).toBe('doc-1');
  });

  it('opens a window otherwise, leaving Focus first, or says that all are open', () => {
    const shown = { main: { documentId: 'doc-1' } };
    const { arrangement, documents } = harness(shown);
    arrangement.enterFocus('main');
    expect(documents.openDocument('doc-3')).toBe('opened');
    expect(calls).toEqual(['focus false', 'add doc-3']);
    expect(harness(shown, { addWindow: () => undefined }).documents.openDocument('doc-3')).toBe('full');
  });
});

describe('the live editor of a document (#330)', () => {
  const windows = { main: { documentId: 'doc-1', editor: { stored: 'doc-1' } }, w2: { documentId: 'doc-2', editor: { stored: 'doc-5' } } };

  it('needs that window\'s own editor to report the document itself', () => {
    const { documents, windowOf } = harness(windows);
    expect(documents.hasExistingEditor('main', 'doc-1', windowOf('main'))).toBe(true);
    expect(documents.hasExistingEditor('main', 'doc-1', windowOf('w2'))).toBe(false);
    // Only the saved layout still names doc-2.
    expect(documents.activateExistingEditor('w2', 'doc-2', windowOf('w2'))).toBe(false);
    expect(calls).toEqual([]);
    expect(documents.activateExistingEditor('w2', 'doc-5', windowOf('w2'))).toBe(true);
    expect(calls).toEqual(['show w2']);
  });

  it('is never a closing window, or any while the host cannot hand one over', () => {
    for (const over of [{ closing: (id: string) => id === 'main' }, { unavailable: () => true }]) {
      const { documents, windowOf } = harness(windows, over);
      expect(documents.hasExistingEditor('main', 'doc-1', windowOf('main'))).toBe(false);
    }
  });
});

it('lists open titles, without windows whose document must not be listed', () => {
  const { documents } = harness({
    main: { documentId: 'doc-1', titleBar: ' Plan ' },
    w2: { editor: { title: 'Loading title ' } },
    w3: { documentId: 'doc-3', editor: { stored: '', title: 'Private' }, titleBar: 'Private' },
  });
  expect(documents.openTitles()).toEqual(['Plan', 'Loading title']);
  expect(documents.openTitles('main')).toEqual(['Loading title']);
  expect(documents.openDocumentIds()).toEqual(['doc-1', 'doc-3']);
  expect(documents.openDocumentIds('main')).toEqual(['doc-3']);
});
