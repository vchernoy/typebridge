import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { shareContent, type ShareSurface } from './share-content';
import { createShareReaderOptions } from './share-reader-options';
import { asTest, testDocument } from './test-elements';

beforeEach(() => { vi.stubGlobal('document', testDocument); });
afterEach(() => { vi.unstubAllGlobals(); });

function setup(surface: Partial<ShareSurface> = {}, editLocked = false) {
  const options = createShareReaderOptions(shareContent({ title: '', text: '', format: 'markdown', ...surface }), editLocked);
  const element = asTest(options.element);
  return { options, control: (id: string) => element.find(id)!, offers: (id: string) => !!element.find(id), text: () => element.find('share-options-toggle')!.textContent };
}

it('says the choices beside Reader options once they are applied', () => {
  const { options, control, text } = setup();
  expect(text()).toBe('Reader optionsRendered page · Title shown · Edit a copy shown');
  control('share-view').value = 'source';
  control('share-heading').checked = false;
  control('share-edit').checked = false;
  options.apply();
  expect(text()).toBe('Reader optionsSource · Title hidden · Edit a copy hidden');
  expect(options.chosen()).toEqual({ view: 'source', heading: false, edit: false });
});

it('calls the handler of the changed control', () => {
  const { options, control } = setup();
  const handlers = { edit: vi.fn(), heading: vi.fn(), view: vi.fn() };
  options.onChange(handlers);
  for (const id of ['share-edit', 'share-heading', 'share-heading', 'share-view']) control(id).dispatchEvent(new Event('change'));
  expect(Object.values(handlers).map((handler) => handler.mock.calls.length)).toEqual([1, 2, 1]);
});

it('never lets a recipient offer Edit that the sender turned off', () => {
  const { options, control } = setup({ edit: false }, true);
  expect(control('share-edit').disabled).toBe(true);
  control('share-edit').checked = true;
  options.apply();
  expect(options.chosen().edit).toBe(false);
});

it('offers the view for Markdown only, and keeps the one a document came with until something changes', () => {
  expect(setup().offers('share-view')).toBe(true);
  const { options, offers } = setup({ format: 'plain', view: 'rendered' });
  expect(offers('share-view')).toBe(false);
  expect(options.chosen().view).toBe('rendered');
  options.apply();
  expect(options.chosen().view).toBe('source');
});
