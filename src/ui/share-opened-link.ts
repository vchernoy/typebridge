/**
 * Share → The short link you opened: on a page opened from a short link, that same link comes first, as
 * it is. It keeps the document, options and expiry it was made with, so nothing is asked; a new link
 * (below it) is for anything else.
 */
import type { OpenedShortLink } from '../editor/short-link';
import { copyOnClick, createSystemShareButton, LINK_COPY_TEXT } from './share-link-actions';

/** "Never expires", or the date and time it stops working, in the reader's own format. */
export function openedShortExpiry(expiresAt: number | null, locale?: string): string {
  if (expiresAt === null) return 'Never expires.';
  return `Expires ${new Date(expiresAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}.`;
}

/** The opened link, and the heading for the new link that follows it. `title` is what the device's share sheet shows. */
export function createOpenedLink(opened: Pick<OpenedShortLink, 'url' | 'expiresAt'>, title: string): HTMLElement[] {
  const block = document.createElement('section');
  block.className = 'share-opened';
  block.setAttribute('aria-labelledby', 'share-opened-heading');
  const heading = document.createElement('p');
  heading.id = 'share-opened-heading';
  heading.className = 'share-opened-heading';
  heading.textContent = 'The short link you opened';
  const note = document.createElement('p');
  note.className = 'share-opened-note';
  note.textContent = `${openedShortExpiry(opened.expiresAt)} It shows the document as it was shared, without your changes to parameters.`;
  const field = document.createElement('input');
  field.type = 'text';
  field.id = 'share-opened-url';
  field.readOnly = true;
  field.spellcheck = false;
  field.value = opened.url;
  field.setAttribute('aria-labelledby', 'share-opened-heading');
  field.addEventListener('focus', () => { field.select(); });
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.id = 'share-opened-copy';
  copy.textContent = 'Copy link';
  const status = document.createElement('p');
  status.className = 'share-status';
  status.setAttribute('aria-live', 'polite');
  copyOnClick(copy, field, status, LINK_COPY_TEXT);
  const row = document.createElement('div');
  row.className = 'share-link-row';
  row.append(field, copy);
  const system = createSystemShareButton('share-opened-system', () => opened.url, title, status);
  if (system) row.append(system);
  block.append(heading, note, row, status);

  const newHeading = document.createElement('p');
  newHeading.className = 'share-opened-heading';
  newHeading.textContent = 'Or make a new link';
  return [block, newHeading];
}
