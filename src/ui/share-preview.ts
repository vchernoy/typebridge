/**
 * Share → Document preview: what the reader sees, collapsed until asked for. A Markdown document that
 * readers get as a rendered page is rendered here too; nothing of the renderer loads before that.
 */
import type { InputValue } from '@vchernoy/calc';
import type { ShareView } from '../editor/share-link';
import { suppliesPageHeading } from '../read/view';
import type { ShareContent } from './share-content';

const PREVIEW_CHARS = 280;

export type SharePreviewDeps = Pick<ShareContent, 'title' | 'text' | 'format'> & {
  view: () => ShareView;
  /** Whether readers see the document title on the page. */
  heading: () => boolean;
  /** The parameter values readers start with; undefined for the author's. */
  values: () => ReadonlyMap<string, InputValue> | undefined;
};

export type SharePreview = {
  element: HTMLElement;
  /** Shows the document again for the choices as they are now; only the latest call may show anything. */
  update: () => Promise<void>;
  /** Shows or hides the title; a rendered page that starts with its own heading needs none. */
  showTitle: () => void;
  close: () => void;
};

/** A short preview of what the reader sees first. */
export function sharePreview(text: string): string {
  const trimmed = text.replace(/\s+$/, '');
  return trimmed.length > PREVIEW_CHARS ? trimmed.slice(0, PREVIEW_CHARS).replace(/\s+\S*$/, '') + '…' : trimmed;
}

/** Preview anchors must not navigate away from the editor or replace its fragment. */
function keepAnchorsInside(element: HTMLElement): void {
  element.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const anchor = event.target.closest<HTMLAnchorElement>('a[href]');
    if (!anchor) return;
    event.preventDefault();
    if (!anchor.getAttribute('href')?.startsWith('#')) return;
    let id: string;
    try { id = decodeURIComponent(anchor.hash.slice(1)); } catch { return; }
    [...element.querySelectorAll('[id]')].find(target => target.id === id)?.scrollIntoView({ block: 'nearest' });
  });
}

export function createSharePreview(deps: SharePreviewDeps): SharePreview {
  const { text, format } = deps;
  const preview = document.createElement('div');
  preview.className = 'share-preview';
  const title = document.createElement('strong');
  title.textContent = deps.title;
  const body = document.createElement('div');
  preview.append(title, body);
  const element = document.createElement('details');
  element.className = 'share-preview-disclosure';
  const summary = document.createElement('summary');
  summary.id = 'share-preview-toggle';
  summary.textContent = 'Document preview';
  element.append(summary, preview);
  keepAnchorsInside(body);

  const showTitle = (): void => {
    title.hidden = !deps.heading() || suppliesPageHeading(body.querySelector(':scope > .active-doc > :first-child'));
  };
  const showSource = (): void => {
    body.className = 'share-preview-text';
    body.textContent = sharePreview(text) || '(empty)';
    showTitle();
    preview.setAttribute('aria-label', format === 'markdown' ? 'Document source preview' : 'What the reader sees');
  };
  showSource();

  let generation = 0;
  let live: ReturnType<typeof import('../view/active-renderer').mountDocument> | undefined;
  let renderer: ReturnType<typeof import('../view/active-renderer').createDocumentRenderer> | undefined;
  const update = async (): Promise<void> => {
    const current = ++generation;
    renderer?.cancel();
    live?.destroy();
    live = undefined;
    showSource();
    if (!element.open || deps.view() !== 'rendered' || format !== 'markdown') return;
    try {
      const { createDocumentRenderer, mountDocument } = await import('../view/active-renderer');
      if (current !== generation) return;
      renderer ??= createDocumentRenderer();
      const rendered = await renderer.render(text, navigator.language);
      if (current !== generation) return;
      body.className = 'share-preview-rendered active-reading';
      live = mountDocument(body, rendered, navigator.language, deps.values());
      showTitle();
      preview.setAttribute('aria-label', 'Rendered document preview');
    } catch {
      if (current !== generation) return;
      live?.destroy();
      live = undefined;
      body.className = 'share-preview-text';
      body.textContent = 'Rendered preview unavailable. Source: ' + (sharePreview(text) || '(empty)');
    }
  };
  element.addEventListener('toggle', () => { void update(); });

  return {
    element,
    update,
    showTitle,
    close: () => {
      generation++;
      renderer?.close();
      live?.destroy();
    },
  };
}
