/** Share → Full link: the field with the whole document in its link, Copy link, and the notes below it. */
import { shareLinkLength } from '../editor/share-link';
import { shortLinksAvailable } from '../editor/short-link';
import { TOO_LARGE_TEXT } from './share-content';
import { createCurrentShareLink, type CurrentShareLink, type ShareLinkState } from './share-current-link';
import { copyOnClick, createSystemShareButton, LINK_COPY_TEXT } from './share-link-actions';

const LONG_LINK_TEXT = 'This link is long. Some messengers, mail apps and social sites cut or refuse long links; if it does not open for the reader, export the document as a file instead.';
const LONG_LINK_SHORT_TEXT = 'This link is long. Some messengers, mail apps and social sites cut or refuse long links; choose Short link above for a link of about 60 characters, or export the document as a file.';

export type ShareFullLinkDeps = {
  /** The link for the choices the dialog opened with. */
  first: string;
  /** Makes the link for the choices as they are now; undefined when the document is too large. */
  make: () => Promise<string | undefined>;
  title: string;
  /** The link changed; empty while there is none. */
  onChange: (url: string) => void;
};

export type ShareFullLink = CurrentShareLink & {
  label: HTMLLabelElement;
  panel: HTMLElement;
};

const lengthNote = (url: string): string =>
  (shareLinkLength(url) === 'long' ? (shortLinksAvailable() ? LONG_LINK_SHORT_TEXT : LONG_LINK_TEXT) : '');

export function createShareFullLink(deps: ShareFullLinkDeps): ShareFullLink {
  const label = document.createElement('label');
  label.htmlFor = 'share-url';
  label.textContent = 'Link';
  const field = document.createElement('input');
  field.type = 'text';
  field.id = 'share-url';
  field.readOnly = true;
  field.spellcheck = false;
  field.addEventListener('focus', () => { field.select(); });
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.id = 'share-copy';
  copy.textContent = 'Copy link';
  const status = document.createElement('p');
  status.className = 'share-status';
  status.setAttribute('aria-live', 'polite');

  // The field is emptied while the link is made again, so no stale link can be copied by hand either.
  const show = (state: ShareLinkState): void => {
    const url = state.kind === 'ready' ? state.url : '';
    field.value = url;
    copy.disabled = !url;
    deps.onChange(url);
    if (state.kind === 'updating') { field.placeholder = 'Updating link…'; return; }
    if (state.kind === 'too-large') field.placeholder = '';
    status.textContent = state.kind === 'too-large' ? TOO_LARGE_TEXT : lengthNote(url);
  };
  const link = createCurrentShareLink(deps.first, deps.make, show);

  copyOnClick(copy, field, status, LINK_COPY_TEXT);
  const row = document.createElement('div');
  row.className = 'share-link-row';
  row.append(field, copy);
  const system = createSystemShareButton('share-system', link.url, deps.title, status);
  if (system) row.append(system);
  const panel = document.createElement('div');
  panel.className = 'share-full-panel';
  panel.append(row, status);

  return { ...link, label, panel };
}
