import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeSharePayload, SHARE_DECOMPRESSED_MAX_BYTES, sharePayloadFromHash } from '../editor/share-link';
import { shortLinksAvailable } from '../editor/short-link';
import { createDocumentRenderer, mountDocument } from '../view/active-renderer';
import { askConfirmChoice } from './confirm-dialog';
import { openShareDialog, sharePreview, shareValuesSummary, type ShareDialogDeps } from './share-dialog';
import { createShortLinkSection } from './short-link-section';
import { asTest, testDocument, TestElement } from './test-elements';

vi.mock('./confirm-dialog', () => ({ askConfirmChoice: vi.fn() }));
vi.mock('../view/active-renderer', () => ({ createDocumentRenderer: vi.fn(), mountDocument: vi.fn() }));
vi.mock('../editor/short-link', async (original) => ({ ...await original<object>(), shortLinksAvailable: vi.fn(() => false) }));
vi.mock('./short-link-section', async (original) => ({ ...await original<object>(), createShortLinkSection: vi.fn() }));

describe('sharePreview', () => {
  it('shows short text whole, without trailing blank lines', () => {
    expect(sharePreview('Привет\nмир\n\n')).toBe('Привет\nмир');
    expect(sharePreview('')).toBe('');
  });
  it('cuts long text at a word boundary with an ellipsis', () => {
    const preview = sharePreview('слово '.repeat(100));
    expect(preview.endsWith('слово…')).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(281);
  });
});

describe('shareValuesSummary', () => {
  it('says which values the reader sees for each choice (#568)', () => {
    expect(shareValuesSummary(2, false, false)).toBe('Readers start with the author’s values, not your 2 current parameters.');
    expect(shareValuesSummary(1, false, true)).toBe('Readers start with your 1 current parameter.');
    expect(shareValuesSummary(2, true, true)).toBe('Readers start with your 2 current parameters and current quiz answers and results.');
    expect(shareValuesSummary(0, true, false)).toBe('Readers start with the author’s values and fresh quizzes, not your current quiz answers and results.');
    expect(shareValuesSummary(0, false, true)).toBe('This document has no current parameters to include.');
  });

  it('names older values of a started quiz only when they are included (#598)', () => {
    expect(shareValuesSummary(1, true, true, ['x = 2', 'y = 5'])).toBe('Readers start with your 1 current parameter and current quiz answers and results. Started quizzes keep their older x = 2, y = 5.');
    expect(shareValuesSummary(1, true, false, ['x = 2'])).not.toContain('x = 2');
  });
});

describe('openShareDialog', () => {
  let close: () => void;
  beforeEach(() => {
    vi.stubGlobal('document', testDocument);
    vi.stubGlobal('navigator', {});
    vi.mocked(shortLinksAvailable).mockReturnValue(false);
    vi.mocked(askConfirmChoice).mockReset().mockImplementation(() => new Promise((resolve) => { close = () => resolve(false); }));
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const open = (deps: Partial<ShareDialogDeps> = {}) => openShareDialog({
    surface: () => ({ title: 'Title', text: 'Text' }), base: () => 'https://site.test/', returnFocus: () => ({}) as HTMLElement, ...deps,
  });
  const shown = () => asTest(vi.mocked(askConfirmChoice).mock.calls[0]![0].message as HTMLElement);

  it('does not open when the page moved on while the link was made', async () => {
    await open({ current: () => false });
    expect(askConfirmChoice).not.toHaveBeenCalled();
  });

  it('only explains a document that is too large to share', async () => {
    const done = open({ surface: () => ({ title: '', text: 'a'.repeat(SHARE_DECOMPRESSED_MAX_BYTES) }) });
    await vi.waitFor(() => expect(askConfirmChoice).toHaveBeenCalled());
    expect(shown().textContent).toContain('too large to share as a link');
    expect(shown().find('share-url')).toBeUndefined();
    close();
    await done;
  });

  it('makes another link for each change, but not after it is closed', async () => {
    const done = open();
    await vi.waitFor(() => expect(askConfirmChoice).toHaveBeenCalled());
    const link = () => shown().find('share-url')!.value;
    const edit = shown().find('share-edit')!;
    const first = link();
    edit.checked = false;
    edit.dispatchEvent(new Event('change'));
    expect(link()).toBe('');
    await vi.waitFor(() => expect(link()).not.toBe(''));
    expect(link()).not.toBe(first);
    expect(shown().find('share-embed-code')!.value).toContain(new URL(link()).hash);
    edit.dispatchEvent(new Event('change'));
    close();
    await done;
    await settle();
    expect(link()).toBe('');
  });

  it('opens also when the link could not be made, and makes it on Try again (#808)', async () => {
    let broken = true;
    const done = open({ base: () => { if (broken) throw new Error('no link'); return 'https://site.test/'; } });
    await vi.waitFor(() => expect(askConfirmChoice).toHaveBeenCalled());
    const retry = shown().find('share-retry')!;
    expect(shown().textContent).toContain('The link could not be made right now.');
    expect(shown().find('share-copy-embed')!.disabled).toBe(true);
    broken = false;
    retry.dispatchEvent(new Event('click'));
    await vi.waitFor(() => expect(shown().find('share-url')!.value).not.toBe(''));
    expect(retry.hidden).toBe(true);
    close();
    await done;
  });

  it('keeps the view of a format this version does not know when another option changes (#808)', async () => {
    const done = open({ surface: () => ({ title: 'Title', text: 'Text', format: 'future-markdown', view: 'rendered' }) });
    await vi.waitFor(() => expect(askConfirmChoice).toHaveBeenCalled());
    const heading = shown().find('share-heading')!;
    heading.checked = false;
    heading.dispatchEvent(new Event('change'));
    const link = () => shown().find('share-url')!.value;
    await vi.waitFor(() => expect(link()).not.toBe(''));
    const decoded = await decodeSharePayload(sharePayloadFromHash(new URL(link()).hash));
    expect(decoded).toMatchObject({ ok: true, document: { format: 'future-markdown', view: 'rendered', heading: false } });
    close();
    await done;
  });

  it('stops the preview when it is closed', async () => {
    const closeRenderer = vi.fn();
    const destroy = vi.fn();
    vi.mocked(createDocumentRenderer).mockReturnValue({ render: async () => ({}), cancel: () => {}, close: closeRenderer } as unknown as ReturnType<typeof createDocumentRenderer>);
    vi.mocked(mountDocument).mockReturnValue({ destroy } as unknown as ReturnType<typeof mountDocument>);
    const done = open({ surface: () => ({ title: 'Title', text: 'Text', format: 'markdown' }) });
    await vi.waitFor(() => expect(askConfirmChoice).toHaveBeenCalled());
    const preview = shown().findClass('share-preview-disclosure')!;
    preview.open = true;
    preview.dispatchEvent(new Event('toggle'));
    await vi.waitFor(() => expect(mountDocument).toHaveBeenCalled());
    expect(closeRenderer).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
    close();
    await done;
    expect(closeRenderer).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('stays closed after a sign-in when the page shows something else by then', async () => {
    vi.mocked(shortLinksAvailable).mockReturnValue(true);
    vi.mocked(createShortLinkSection).mockReturnValue({ element: new TestElement() as unknown as HTMLElement, invalidate: () => {}, activate: () => {} });
    vi.mocked(askConfirmChoice).mockImplementation(({ signal }) => new Promise((resolve) => { signal!.addEventListener('abort', () => resolve(false)); }));
    let current = true;
    const done = open({ current: () => current });
    await vi.waitFor(() => expect(askConfirmChoice).toHaveBeenCalled());
    vi.mocked(createShortLinkSection).mock.calls[0]![0].requestSignIn(async () => {
      current = false;
      return () => {};
    });
    await done;
    expect(askConfirmChoice).toHaveBeenCalledOnce();
  });
});
