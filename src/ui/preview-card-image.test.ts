import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LinkPreviewText } from '../editor/short-link';
import { renderPreviewCard } from './preview-card';
import { createPreviewCardImage } from './preview-card-image';

vi.mock('./preview-card', () => ({ renderPreviewCard: vi.fn() }));

const text = (title: string): LinkPreviewText => ({ title, description: '' });
let drawn: Map<string, (png: Blob | null) => void>;

beforeEach(() => {
  vi.useFakeTimers();
  drawn = new Map();
  vi.mocked(renderPreviewCard).mockReset().mockImplementation(({ title }) => new Promise((resolve) => { drawn.set(title, resolve); }));
  vi.stubGlobal('document', { createElement: () => ({}) });
  vi.stubGlobal('FileReader', class {
    result = '';
    onload = (): void => undefined;
    readAsDataURL(image: Blob): void { this.result = `data:${image.type}`; this.onload(); }
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('draws once per text, for the dialog and for the upload', () => {
  const card = createPreviewCardImage(() => undefined);
  const first = card.cardFor(text('a'));
  expect(card.cardFor(text('a'))).toBe(first);
  expect(card.cardFor(text('b'))).not.toBe(first);
  expect(renderPreviewCard).toHaveBeenCalledTimes(2);
});

it('shows the latest text even when an older card is drawn later, and hides without a title', async () => {
  let chosen: LinkPreviewText | 'empty' = text('a');
  const card = createPreviewCardImage(() => chosen);
  const type = async (value: LinkPreviewText | 'empty') => { chosen = value; card.show(); await vi.advanceTimersByTimeAsync(250); };
  await type(text('a'));
  await type(text('b'));
  drawn.get('b')!({ type: 'b' } as Blob);
  await vi.runAllTimersAsync();
  drawn.get('a')!({ type: 'a' } as Blob);
  await vi.runAllTimersAsync();
  expect(card.element).toMatchObject({ hidden: false, src: 'data:b' });
  await type('empty');
  expect(card.element.hidden).toBe(true);
});

it('shows no image where the card cannot be drawn', async () => {
  vi.mocked(renderPreviewCard).mockRejectedValue(new Error('no canvas'));
  const card = createPreviewCardImage(() => text('a'));
  card.show();
  await vi.runAllTimersAsync();
  expect(card.element.hidden).toBe(true);
  expect(await card.cardFor(text('a'))).toBeNull();
});
