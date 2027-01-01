import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RenderPayload } from '@vchernoy/active-runtime/render';
import { createDocumentRenderer, mountDocument } from '../view/active-renderer';
import type { ShareView } from '../editor/share-link';
import { createSharePreview } from './share-preview';
import { asTest, testDocument, type TestElement } from './test-elements';

vi.mock('../view/active-renderer', () => ({ createDocumentRenderer: vi.fn(), mountDocument: vi.fn() }));

const settle = () => new Promise((resolve) => setTimeout(resolve));
let events: string[];
let renders: { resolve: () => void; reject: (error: Error) => void }[];
/** The first element of the rendered page. */
let first: { tagName: string; textContent: string } | null;

beforeEach(() => {
  events = [];
  renders = [];
  first = null;
  vi.stubGlobal('document', testDocument);
  vi.stubGlobal('navigator', { language: 'ru' });
  vi.mocked(createDocumentRenderer).mockReset().mockImplementation(() => ({
    render: (_text, locale) => new Promise((resolve, reject) => {
      events.push(`render ${locale}`);
      renders.push({ resolve: () => resolve({} as RenderPayload), reject });
    }),
    cancel: () => { events.push('cancel'); },
    close: () => { events.push('close renderer'); },
  }) as ReturnType<typeof createDocumentRenderer>);
  vi.mocked(mountDocument).mockReset().mockImplementation((root, _result, _locale, inputs) => {
    events.push(`mount ${JSON.stringify(inputs && [...inputs])}`);
    (root as unknown as TestElement).textContent = 'rendered';
    (root as unknown as TestElement).querySelector = () => first as unknown as TestElement;
    return { destroy: () => { events.push('destroy'); } } as ReturnType<typeof mountDocument>;
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

function setup(format = 'markdown') {
  const choices = { view: 'rendered' as ShareView, heading: true, values: undefined as ReadonlyMap<string, number> | undefined };
  const preview = createSharePreview({
    title: 'Title', text: '**source**', format, view: () => choices.view, heading: () => choices.heading, values: () => choices.values,
  });
  const element = asTest(preview.element);
  const open = async (): Promise<void> => {
    element.open = true;
    element.dispatchEvent(new Event('toggle'));
    await settle();
  };
  return { preview, choices, element, open, text: () => element.textContent.replace('Document previewTitle', '') };
}

it('loads no renderer while it is collapsed, or for a document readers see as written', async () => {
  const collapsed = setup();
  await collapsed.preview.update();
  const plain = setup('plain');
  await plain.open();
  const source = setup();
  source.choices.view = 'source';
  await source.open();
  expect([collapsed, plain, source].map(({ text }) => text())).toEqual(['**source**', '**source**', '**source**']);
  expect(createDocumentRenderer).not.toHaveBeenCalled();
});

it('renders with the values readers start with, and keeps one renderer', async () => {
  const { preview, choices, open, text } = setup();
  await open();
  renders[0]!.resolve();
  await settle();
  expect(text()).toBe('rendered');
  choices.values = new Map([['x', 2]]);
  void preview.update();
  expect(text()).toBe('**source**');
  await settle();
  renders[1]!.resolve();
  await settle();
  expect(events).toEqual(['render ru', 'mount undefined', 'cancel', 'destroy', 'render ru', 'mount [["x",2]]']);
  expect(createDocumentRenderer).toHaveBeenCalledTimes(1);
});

it('drops a render that was overtaken, or that ends after the dialog is closed', async () => {
  const { preview, open, text } = setup();
  await open();
  void preview.update();
  await settle();
  renders[0]!.resolve();
  await settle();
  expect(text()).toBe('**source**');
  preview.close();
  renders[1]!.resolve();
  await settle();
  expect(mountDocument).not.toHaveBeenCalled();
  expect(events).toEqual(['render ru', 'cancel', 'render ru', 'close renderer']);
});

it('shows the source when the page cannot be rendered, unless that answer is late', async () => {
  const { preview, open, text } = setup();
  await open();
  renders[0]!.reject(new Error('no Worker'));
  await settle();
  expect(text()).toBe('Rendered preview unavailable. Source: **source**');
  void preview.update();
  await settle();
  preview.close();
  renders[1]!.reject(new Error('closed'));
  await settle();
  expect(text()).toBe('**source**');
});

it('stops the live document on closing', async () => {
  const { preview, open } = setup();
  await open();
  renders[0]!.resolve();
  await settle();
  preview.close();
  expect(events.slice(-2)).toEqual(['close renderer', 'destroy']);
});

it('hides the title when readers don’t see it, or the page starts with its own heading', async () => {
  const titles: TestElement[] = [];
  vi.stubGlobal('document', { createElement: (tag: string) => {
    const element = testDocument.createElement();
    if (tag === 'strong') titles.push(element);
    return element;
  } });
  const { preview, choices, open } = setup();
  const hidden = (): boolean => { preview.showTitle(); return titles[0]!.hidden; };
  expect(hidden()).toBe(false);
  choices.heading = false;
  expect(hidden()).toBe(true);
  choices.heading = true;
  first = { tagName: 'H1', textContent: 'Heading' };
  await open();
  renders[0]!.resolve();
  await settle();
  expect(titles[0]!.hidden).toBe(true);
  first = { tagName: 'P', textContent: 'Text' };
  expect(hidden()).toBe(false);
});
