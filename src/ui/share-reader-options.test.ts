import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { shareContent, type ShareSurface } from './share-content';
import { createShareReaderOptions } from './share-reader-options';
import { asTest, testDocument } from './test-elements';

beforeEach(() => { vi.stubGlobal('document', testDocument); });
afterEach(() => { vi.unstubAllGlobals(); });

function setup(surface: Partial<ShareSurface> = {}, editLocked = false) {
  const options = createShareReaderOptions(shareContent({ title: '', text: '', format: 'markdown', ...surface }), editLocked);
  const element = asTest(options.element);
  const control = (id: string) => element.find(id)!;
  /** The person sets a control. */
  const choose = (id: string, state: { value: string } | { checked: boolean }): void => {
    Object.assign(control(id), state).dispatchEvent(new Event('change'));
  };
  return { options, control, choose, offers: (id: string) => !!element.find(id), text: () => element.find('share-options-toggle')!.textContent };
}

it('says the choices beside Reader options after each change', () => {
  const { options, choose, text } = setup();
  expect(text()).toBe('Reader optionsRendered page · Title shown · Edit a copy shown');
  choose('share-view', { value: 'source' });
  expect(text()).toBe('Reader optionsSource · Title shown · Edit a copy shown');
  choose('share-heading', { checked: false });
  expect(text()).toBe('Reader optionsSource · Title hidden · Edit a copy shown');
  choose('share-edit', { checked: false });
  expect(text()).toBe('Reader optionsSource · Title hidden · Edit a copy hidden');
  expect(options.chosen()).toEqual({ view: 'source', heading: false, edit: false });
});

it('has the new choice already when the handler of a change runs (#808)', () => {
  const { options, choose } = setup();
  const seen: unknown[] = [];
  const see = (): void => { seen.push(options.chosen()); };
  options.onChange({ edit: see, heading: see, view: see });
  choose('share-view', { value: 'source' });
  choose('share-heading', { checked: false });
  choose('share-edit', { checked: false });
  expect(seen).toEqual([
    { view: 'source', heading: true, edit: true }, { view: 'source', heading: false, edit: true }, { view: 'source', heading: false, edit: false },
  ]);
});

it('calls the handler of the changed control', () => {
  const { options, control } = setup();
  const handlers = { edit: vi.fn(), heading: vi.fn(), view: vi.fn() };
  options.onChange(handlers);
  for (const id of ['share-edit', 'share-heading', 'share-heading', 'share-view']) control(id).dispatchEvent(new Event('change'));
  expect(Object.values(handlers).map((handler) => handler.mock.calls.length)).toEqual([1, 2, 1]);
});

it('never lets a recipient offer Edit that the sender turned off', () => {
  const { options, control, choose } = setup({ edit: false }, true);
  expect(control('share-edit').disabled).toBe(true);
  choose('share-edit', { checked: true });
  expect(options.chosen().edit).toBe(false);
});

it('offers the view for Markdown only, and otherwise keeps the one the document came with (#808)', () => {
  expect(setup().offers('share-view')).toBe(true);
  for (const view of ['rendered', 'source'] as const) {
    const { options, choose, offers, text } = setup({ format: 'future-markdown', view });
    expect(offers('share-view')).toBe(false);
    expect(options.chosen().view).toBe(view);
    choose('share-heading', { checked: false });
    expect(options.chosen()).toEqual({ view, heading: false, edit: true });
    expect(text()).toContain(view === 'rendered' ? 'Rendered page' : 'Source');
  }
});
