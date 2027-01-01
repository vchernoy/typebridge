/** Share → Embed on another website: the HTML for the current full link. Secondary to the link, so it stays collapsed like the preview. */
import { copyOnClick } from './share-link-actions';

const COPY_TEXT = {
  copied: 'Embed code copied.',
  refused: 'Copy unavailable. The embed code is selected; use your device’s copy command.',
};

export type ShareEmbed = {
  element: HTMLElement;
  /** Shows the code for this link; empty while there is none. */
  show: (url: string) => void;
};

export function embedCode(url: string): string {
  const target = new URL(url);
  target.pathname = '/embed.html';
  // Attribute-escape the entire URL before putting it in generated HTML.
  const safeUrl = target.toString().replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  return '<iframe src="' + safeUrl + '" width="100%" height="450" style="border:0" loading="lazy" referrerpolicy="no-referrer" title="Interactive document"></iframe>';
}

export function createShareEmbed(): ShareEmbed {
  const element = document.createElement('details');
  element.className = 'share-embed-disclosure';
  const summary = document.createElement('summary');
  summary.id = 'share-embed-toggle';
  summary.textContent = 'Embed on another website';
  const hint = document.createElement('p');
  hint.className = 'share-embed-hint';
  hint.textContent = 'Paste this HTML into a page that allows iframes. The document travels in the code, like the link.';
  const label = document.createElement('label');
  label.htmlFor = 'share-embed-code';
  label.className = 'visually-hidden';
  label.textContent = 'Embed code';
  const code = document.createElement('textarea');
  code.id = 'share-embed-code';
  code.readOnly = true;
  code.rows = 3;
  code.spellcheck = false;
  code.addEventListener('focus', () => code.select());
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.id = 'share-copy-embed';
  copy.textContent = 'Copy embed code';
  // Embed copying reports next to its own button: the link status sits in the full-link panel,
  // which is hidden while Short link is chosen (#482 review).
  const status = document.createElement('p');
  status.className = 'share-embed-status';
  status.setAttribute('aria-live', 'polite');
  copyOnClick(copy, code, status, COPY_TEXT);
  element.append(summary, hint, label, code, copy, status);

  return {
    element,
    show: (url) => {
      code.value = url ? embedCode(url) : '';
      copy.disabled = !code.value;
    },
  };
}
