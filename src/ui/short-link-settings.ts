/**
 * Settings → Short links (#481): the short links made in this browser, with Delete and, for a link
 * that has or may have a public preview, Remove preview (#514, #622), and the site owner's key. They lived in the Share
 * dialog until #481; Share keeps only making a link.
 * Shown only when the short-link API is configured.
 */
import {
  deleteCreatedShortLink, forgetCreatedShortLink, forgetShortLinkPreview, listCreatedShortLinks, readOwnerKey, removeShortLinkPreview, shortLinksAvailable, writeOwnerKey,
  CREATED_SHORT_LINKS_STORAGE, OWNER_KEY_STORAGE,
} from '../editor/short-link';

const ABOUT_TEXT = 'Short links you make in Share are listed here until they expire, so you can delete them later. Deleting one stops it from opening for anyone.';

export function describeShortLinkExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return 'Never expires.';
  return `Expires ${new Date(expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.`;
}

/** Said of a link whose longer expiry may or may not have been set (#521 review). */
export const UNCONFIRMED_EXPIRY_TEXT = 'Expiry not confirmed: 1 day, or the longer expiry chosen.';

/** The server no longer has the link, so it is only taken off the list. */
const GONE_TEXT = 'This short link no longer exists (it expired or was deleted). Removed from the list.';

export function setupShortLinkSettings(panel: HTMLElement | null = document.querySelector('#settings-panel')): void {
  if (!panel || !shortLinksAvailable()) return;
  const heading = document.createElement('h3');
  heading.id = 'settings-short-links-title';
  heading.textContent = 'Short links';
  heading.tabIndex = -1;
  const group = document.createElement('div');
  group.id = 'settings-short-links';
  group.className = 'settings-group';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-labelledby', heading.id);
  const about = document.createElement('p');
  about.className = 'setting-note';
  about.textContent = ABOUT_TEXT;
  const empty = document.createElement('p');
  empty.id = 'settings-short-links-empty';
  empty.textContent = 'No short links made in this browser.';
  const list = document.createElement('ul');
  list.id = 'settings-short-links-list';
  list.className = 'short-link-list';
  const status = document.createElement('p');
  status.id = 'settings-short-links-status';
  status.setAttribute('role', 'status');

  const focusLost = (): boolean => document.activeElement === document.body || !document.activeElement;
  /** Takes a link that no longer exists off the list. */
  const takeOff = (id: string, message: string): void => {
    forgetCreatedShortLink(id);
    status.textContent = message;
    render();
    // The button is gone: keep focus in the group rather than on the page body.
    if (focusLost()) (list.querySelector('button') ?? heading).focus({ preventScroll: true });
  };
  const render = (): void => {
    const records = listCreatedShortLinks();
    empty.hidden = records.length > 0;
    list.hidden = records.length === 0;
    list.replaceChildren(...records.map((record) => {
      const item = document.createElement('li');
      const label = document.createElement('span');
      const created = new Date(record.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
      const address = record.previewTitle === undefined ? `/s/#${record.id}` : `/p/${record.id}`;
      label.textContent = `…${address} · made ${created} · ${record.expiryUnconfirmed ? UNCONFIRMED_EXPIRY_TEXT : describeShortLinkExpiry(record.expiresAt)}`;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Delete';
      button.dataset.deleteLink = record.id;
      button.setAttribute('aria-label', `Delete short link ${record.id}`);
      button.addEventListener('click', () => {
        void (async () => {
          button.disabled = true;
          const outcome = await deleteCreatedShortLink(record.id, record.deleteToken);
          button.disabled = false;
          if (outcome === 'failed') { status.textContent = 'The short link could not be deleted right now. Try again.'; return; }
          takeOff(record.id, outcome === 'deleted' ? 'Short link deleted. It no longer opens.' : GONE_TEXT);
        })();
      });
      item.append(label, ' ');
      if (!record.noPreview) {
        if (record.previewTitle === undefined) label.append(' May have a public preview.');
        else {
          // The title may run the other way than the text around it.
          const title = document.createElement('bdi');
          title.textContent = record.previewTitle;
          label.append(' Public preview: “', title, '”.');
        }
        const removePreview = document.createElement('button');
        removePreview.type = 'button';
        removePreview.textContent = 'Remove preview';
        removePreview.setAttribute('aria-label', `Remove preview of short link ${record.id}`);
        removePreview.addEventListener('click', () => {
          void (async () => {
            removePreview.disabled = true;
            const outcome = await removeShortLinkPreview(record.id, record.deleteToken);
            removePreview.disabled = false;
            if (outcome === 'failed') {
              status.textContent = 'Could not remove the preview. Try again.';
              // Some browsers drop focus from a disabled button.
              if (focusLost()) removePreview.focus({ preventScroll: true });
              return;
            }
            if (outcome === 'gone') { takeOff(record.id, GONE_TEXT); return; }
            forgetShortLinkPreview(record.id);
            // The server gives the same answer when there was no preview to remove.
            status.textContent = record.previewTitle === undefined
              ? 'The link has no public preview now and still opens. Sites that already showed one may keep it for a while.'
              : 'Preview removed. The link still opens. Sites that already showed the preview may keep it for a while.';
            render();
            if (focusLost()) (list.querySelector<HTMLElement>(`[data-delete-link="${record.id}"]`) ?? heading).focus({ preventScroll: true });
          })();
        });
        item.append(removePreview, ' ');
      }
      item.append(button);
      return item;
    }));
  };

  // Owner key: lets the site owner make links that never expire. Kept only in this browser.
  const owner = document.createElement('details');
  owner.className = 'short-link-owner';
  const ownerSummary = document.createElement('summary');
  ownerSummary.id = 'settings-owner-key-toggle';
  ownerSummary.textContent = 'Owner key';
  const ownerHint = document.createElement('p');
  ownerHint.className = 'setting-note';
  ownerHint.textContent = 'For the owner of this TypeBridge site: the owner key allows links that never expire. It is kept only in this browser and is never put in a link.';
  const ownerLabel = document.createElement('label');
  ownerLabel.htmlFor = 'settings-owner-key';
  ownerLabel.textContent = 'Owner key';
  const ownerInput = document.createElement('input');
  ownerInput.type = 'password';
  ownerInput.id = 'settings-owner-key';
  ownerInput.autocomplete = 'off';
  ownerInput.spellcheck = false;
  const ownerSave = document.createElement('button');
  ownerSave.type = 'button';
  ownerSave.id = 'settings-owner-key-save';
  ownerSave.textContent = 'Save key';
  ownerSave.addEventListener('click', () => {
    const value = ownerInput.value.trim();
    status.textContent = writeOwnerKey(value)
      ? value ? 'Owner key saved in this browser.' : 'Owner key removed from this browser.'
      : 'The owner key could not be saved: this browser blocks site storage.';
  });
  const ownerRow = document.createElement('div');
  ownerRow.className = 'short-link-owner-row';
  ownerRow.append(ownerInput, ownerSave);
  owner.append(ownerSummary, ownerHint, ownerLabel, ownerRow);

  group.append(heading, about, empty, list, owner, status);
  // After Account when it is there (it inserts itself right after the header, also later).
  const head = panel.querySelector('.settings-head');
  const account = panel.querySelector('#settings-account');
  if (account) account.after(group);
  else if (head) head.after(group);
  else panel.prepend(group);

  const refresh = (): void => {
    render();
    ownerInput.value = readOwnerKey();
  };
  refresh();
  // Links are made in Share, possibly in another window: refresh when Settings opens and when
  // another window changes the list or the key.
  new MutationObserver(() => { if (!panel.hidden) { status.textContent = ''; refresh(); } }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  addEventListener('storage', (event) => {
    if (event.key === null || event.key === CREATED_SHORT_LINKS_STORAGE || event.key === OWNER_KEY_STORAGE) refresh();
  });
}
