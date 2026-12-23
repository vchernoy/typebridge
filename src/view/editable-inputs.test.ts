import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InputValue } from '@vchernoy/calc';

const store = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
  epoch: 'first',
  revision: 0,
}));
vi.mock('../editor/editable-input-state', () => ({ openEditableInputs: store.open }));

import { createEditableInputs, type EditableInputAccess } from './editable-inputs';

type Live = Parameters<Awaited<ReturnType<ReturnType<typeof createEditableInputs>['prepare']>>['bind']>[0];

/** Just enough of the page for the inputs panel; one node per created element. */
function element() {
  return { hidden: false, textContent: '', setAttribute: () => undefined, append: () => undefined, after: () => undefined } as unknown as HTMLElement;
}

/** A mounted document with one input, `x`. */
function mounted(values: ReadonlyMap<string, InputValue>) {
  const inputs = new Map<string, InputValue>([['x', 2], ...values]);
  let changed = () => undefined as void;
  const live = {
    session: {
      allInputValues: () => inputs,
      subscribe: (listener: () => void) => { changed = listener; return () => undefined; },
    },
    quizState: () => ({ version: 1, groups: [] }),
    onQuizState: () => undefined,
    resetInputs: () => undefined,
  } as unknown as Live;
  return { live, enter(value: number) { inputs.set('x', value); changed(); } };
}

/** An editor showing a new document whose first save has not committed. */
function newDocument() {
  const nodes: HTMLElement[] = [];
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', {
    createElement: () => { const node = element(); nodes.push(node); return node; },
    querySelector: () => element(),
  });
  const access = {
    db: {} as IDBDatabase,
    draft: { id: 'doc', title: '', text: '', updatedAt: 1, revision: 0 },
    public: true,
    canEditInputs: true,
  } as EditableInputAccess;
  const inputs = createEditableInputs(() => access, () => undefined);
  const status = () => nodes.find(node => node.id === 'editable-input-status')!.textContent;
  const view = async () => {
    const prepared = await inputs.prepare('doc', () => true);
    const document = mounted(prepared.initialInputs);
    prepared.bind(document.live);
    return { ...document, prepared };
  };
  const commitFirstSave = async (epoch = 'first') => {
    access.draft = { ...access.draft, revision: 1, inputEpoch: epoch };
    inputs.check();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { access, inputs, status, view, commitFirstSave };
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(store, { epoch: 'first', revision: 0 });
  store.save.mockReset().mockResolvedValue('saved');
  store.open.mockReset().mockImplementation(async () => ({
    inputs: new Map(), quiz: undefined, epoch: store.epoch, revision: store.revision, save: store.save, close: () => undefined,
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('inputs entered before the first save (#590)', () => {
  it('saves them from the mounted view once that save commits', async () => {
    const page = newDocument();
    const { enter } = await page.view();
    enter(5);
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.open).not.toHaveBeenCalled();
    expect(page.status()).toContain('temporary');

    await page.commitFirstSave();
    expect(page.status()).toBe('Saving inputs…');
    await vi.advanceTimersByTimeAsync(500);
    expect(store.save).toHaveBeenCalledExactlyOnceWith(new Map([['x', 5]]), 0, undefined);
    expect(page.status()).toBe('Inputs saved on this device.');
    // Share offers the same values only when their policy matches the saved row.
    expect(page.inputs.capture()?.values).toEqual([['x', 5]]);

    // Later saves of the source must not reopen the store.
    page.inputs.check();
    enter(7);
    await vi.advanceTimersByTimeAsync(500);
    expect(store.open).toHaveBeenCalledOnce();
    expect(store.save).toHaveBeenLastCalledWith(new Map([['x', 7]]), expect.any(Number), undefined);
  });

  it('writes nothing until an input changes, and then saves it', async () => {
    const page = newDocument();
    const { enter } = await page.view();
    await page.commitFirstSave();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.save).not.toHaveBeenCalled();
    expect(page.status()).toBe('Inputs are saved separately from source.');
    enter(6);
    await vi.advanceTimersByTimeAsync(500);
    expect(store.save).toHaveBeenCalledOnce();
  });

  it('opens the store when the save commits while the document is still rendering', async () => {
    const page = newDocument();
    const prepared = await page.inputs.prepare('doc', () => true);
    await page.commitFirstSave();
    expect(store.open).not.toHaveBeenCalled();
    prepared.bind(mounted(prepared.initialInputs).live);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.open).toHaveBeenCalledOnce();
  });

  it('never saves values once the document was private, even after Autosave is on again', async () => {
    const page = newDocument();
    const { enter } = await page.view();
    page.access.public = false;
    page.inputs.check();
    enter(5);
    page.access.public = true;
    await page.commitFirstSave();
    enter(6);
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.open).not.toHaveBeenCalled();
    expect(page.status()).toContain('temporary');
  });

  it('writes nothing when the document goes private while the store opens', async () => {
    const page = newDocument();
    const { enter } = await page.view();
    enter(5);
    page.access.draft = { ...page.access.draft, revision: 1, inputEpoch: 'first' };
    page.inputs.check();
    page.access.public = false;
    await vi.advanceTimersByTimeAsync(5000);
    page.access.public = true;
    page.inputs.check();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.save).not.toHaveBeenCalled();
    expect(page.status()).toContain('temporary');
  });

  it('writes nothing when the row went through a privacy cycle after that save', async () => {
    const page = newDocument();
    const { enter } = await page.view();
    enter(5);
    store.epoch = 'second';
    await page.commitFirstSave('first');
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.save).not.toHaveBeenCalled();
    expect(page.status()).toContain('temporary');
  });

  it('keeps the entered values and offers Load when another window saved inputs first', async () => {
    const page = newDocument();
    const { enter } = await page.view();
    enter(5);
    store.revision = 1;
    await page.commitFirstSave();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.save).not.toHaveBeenCalled();
    expect(page.status()).toContain('Saved inputs changed');
    expect((await page.view()).prepared.initialInputs).toEqual(new Map([['x', 5]]));
  });

  it('leaves the store closed when the view is closed while it opens', async () => {
    const page = newDocument();
    const { enter, prepared } = await page.view();
    enter(5);
    page.access.draft = { ...page.access.draft, revision: 1, inputEpoch: 'first' };
    page.inputs.check();
    prepared.destroy();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.save).not.toHaveBeenCalled();
    // The next Preview opens it as usual and saves the values kept in memory.
    await page.view();
    await vi.advanceTimersByTimeAsync(500);
    expect(store.save).toHaveBeenCalledExactlyOnceWith(new Map([['x', 5]]), 0, undefined);
  });
});
