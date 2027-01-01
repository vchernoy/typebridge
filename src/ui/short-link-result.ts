/** Share → Short link: the link just made, with Copy and Delete this link. */
import { deleteShortLink, forgetCreatedShortLink } from '../editor/short-link';

export type MadeShortLink = { id: string; deleteToken: string };

export type ShortLinkResultDeps = {
  announce: (text: string) => void;
  /** The link is gone: the section starts over. */
  invalidate: () => void;
};

export type ShortLinkResult = {
  element: HTMLElement;
  /** The link made with the current choices; it is not shown yet while its expiry and card are set. */
  made: () => MadeShortLink | undefined;
  hold: (link: MadeShortLink) => void;
  show: (url: string) => void;
  selectLink: () => void;
  clear: () => void;
};

export function createShortLinkResult(deps: ShortLinkResultDeps): ShortLinkResult {
  let made: MadeShortLink | undefined;
  const linkLabel = document.createElement('label');
  linkLabel.htmlFor = 'share-short-url';
  linkLabel.className = 'visually-hidden';
  linkLabel.textContent = 'Short link address';
  const link = document.createElement('input');
  link.type = 'text';
  link.id = 'share-short-url';
  link.readOnly = true;
  link.spellcheck = false;
  link.addEventListener('focus', () => link.select());
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.id = 'share-short-copy';
  copy.textContent = 'Copy';
  copy.setAttribute('aria-label', 'Copy short link');
  // Deleting is secondary: a small text button, not a peer of Copy (#481).
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.id = 'share-short-delete';
  remove.className = 'text-button share-text-button';
  remove.textContent = 'Delete this link';
  const result = document.createElement('div');
  result.className = 'share-short-result';
  result.hidden = true;
  const resultRow = document.createElement('div');
  resultRow.className = 'share-short-row';
  resultRow.append(linkLabel, link, copy);
  result.append(resultRow, remove);

  const selectLink = (): void => {
    link.focus();
    link.select();
  };
  const deleteMade = async (id: string, deleteToken: string): Promise<void> => {
    remove.disabled = true;
    const deleted = await deleteShortLink(id, deleteToken);
    remove.disabled = false;
    if (!deleted) { deps.announce('The short link could not be deleted right now. Try again.'); return; }
    forgetCreatedShortLink(id);
    if (made?.id === id) deps.invalidate();
    deps.announce('Short link deleted. It no longer opens.');
  };
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link.value);
      deps.announce('Short link copied.');
    } catch {
      selectLink();
      deps.announce('Copy unavailable. The link is selected; use your device’s copy command.');
    }
  });
  remove.addEventListener('click', () => {
    if (made) void deleteMade(made.id, made.deleteToken);
  });

  return {
    element: result,
    made: () => made,
    hold: (value) => { made = value; },
    show: (url) => {
      link.value = url;
      result.hidden = false;
    },
    selectLink,
    clear: () => {
      made = undefined;
      result.hidden = true;
      link.value = '';
    },
  };
}
