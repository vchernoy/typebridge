/**
 * Documents → Shared → Shared by me (#568): the short links made in this browser, with Copy, Delete
 * and, for a link that has or may have a public preview, Remove preview (#514, #622). They were
 * listed in Settings → Short links before. Shown only when the short-link API is configured.
 */
import {
  deleteCreatedShortLink, forgetCreatedShortLink, forgetShortLinkPreview, listCreatedShortLinks, removeShortLinkPreview, shortLinksAvailable,
  CREATED_SHORT_LINKS_STORAGE, type CreatedShortLink,
} from '../editor/short-link';

const ABOUT_TEXT = 'Short links you made in this browser, until they expire. Deleting one stops it from opening for anyone.';
/** One text for every link without its address: the record does not say which of these it was. */
export const NO_COPY_TEXT = 'Copy is not available for links made earlier, for private documents, after saved data was cleared, or when browser storage was full.';

const dateAndTime = (time: number): string => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function describeShortLinkExpiry(expiresAt: number | null): string {
  return expiresAt === null ? 'Never expires.' : `Expires ${dateAndTime(expiresAt)}.`;
}

/** Said of a link whose longer expiry may or may not have been set (#521 review). */
export const UNCONFIRMED_EXPIRY_TEXT = 'Expiry not confirmed: 1 day, or the longer expiry chosen.';

/** The server no longer has the link, so it is only taken off the list. */
const GONE_TEXT = 'This short link no longer exists (it expired or was deleted). Removed from the list.';

/** Tells two links to one document apart in button names. */
export function shortLinkName(record: CreatedShortLink): string {
  return record.title === undefined ? record.id : `${record.id} for ${record.title}`;
}

export function setupSharedByMe(group: HTMLElement | null = document.querySelector('#doc-group-shared'), menu: HTMLElement | null = document.querySelector('#doc-menu')): void {
  if (!group || !shortLinksAvailable()) return;
  const section = document.createElement('details');
  section.id = 'shared-by-me';
  const summary = document.createElement('summary');
  summary.textContent = 'Shared by me';
  const about = document.createElement('p');
  about.textContent = ABOUT_TEXT;
  const empty = document.createElement('p');
  empty.id = 'shared-by-me-empty';
  empty.textContent = 'No short links made in this browser.';
  const list = document.createElement('ul');
  list.id = 'shared-by-me-list';
  const status = document.createElement('p');
  status.id = 'shared-by-me-status';
  status.setAttribute('role', 'status');
  section.append(summary, about, empty, status, list);
  group.append(section);

  const focusLost = (): boolean => document.activeElement === document.body || !document.activeElement;
  const focus = (element: HTMLElement | null | undefined): void => { if (section.open && element?.checkVisibility()) element.focus({ preventScroll: true }); };
  /** Takes a link that no longer exists off the list. */
  const takeOff = (id: string, message: string): void => {
    forgetCreatedShortLink(id);
    status.textContent = message;
    render();
    // The button is gone: keep focus in the list rather than on the page body.
    if (focusLost()) focus(list.querySelector<HTMLElement>('button') ?? summary);
  };

  /** A button that waits for its action; the outcome is said in the status line. */
  const actionButton = (record: CreatedShortLink, action: 'copy' | 'preview' | 'delete', text: string, name: string, run: () => Promise<void>): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.dataset.linkAction = `${record.id}:${action}`;
    button.setAttribute('aria-label', `${name} ${shortLinkName(record)}`);
    button.addEventListener('click', () => {
      void (async () => {
        button.disabled = true;
        try { await run(); } finally {
          button.disabled = false;
          // Some browsers drop focus from a disabled button.
          if (button.isConnected && focusLost()) focus(button);
        }
      })();
    });
    return button;
  };

  const row = (record: CreatedShortLink): HTMLLIElement => {
    const item = document.createElement('li');
    if (record.title !== undefined) {
      const title = document.createElement('strong');
      title.dir = 'auto';
      title.textContent = record.title;
      item.append(title);
    }
    const label = document.createElement('p');
    label.className = 'shared-description';
    const address = record.previewTitle === undefined ? `/s/#${record.id}` : `/p/${record.id}`;
    label.textContent = `…${address} · made ${dateAndTime(record.createdAt)} · ${record.expiryUnconfirmed ? UNCONFIRMED_EXPIRY_TEXT : describeShortLinkExpiry(record.expiresAt)}`;
    if (record.previewTitle) {
      // The title may run the other way than the text around it.
      const title = document.createElement('bdi');
      title.textContent = record.previewTitle;
      label.append(' Public preview: “', title, '”.');
    } else if (record.previewTitle === '') label.append(' Has a public preview.');
    else if (!record.noPreview) label.append(' May have a public preview.');
    item.append(label);

    const url = record.url;
    if (url === undefined) {
      const note = document.createElement('p');
      note.className = 'shared-description';
      note.textContent = NO_COPY_TEXT;
      item.append(note);
    } else {
      const manual = document.createElement('input');
      manual.type = 'text';
      manual.readOnly = true;
      manual.hidden = true;
      manual.className = 'shared-original-link';
      manual.setAttribute('aria-label', `Short link ${shortLinkName(record)}`);
      const copy = actionButton(record, 'copy', 'Copy', 'Copy short link', async () => {
        manual.hidden = true;
        try {
          await navigator.clipboard.writeText(url);
          status.textContent = 'Short link copied.';
        } catch {
          if (!manual.isConnected) { status.textContent = 'Could not copy the link. Try again.'; return; }
          status.textContent = 'Copy unavailable. The link is selected below; use your device’s copy command.';
          manual.value = url;
          manual.hidden = false;
          focus(manual);
          manual.select();
        }
      });
      item.append(copy, manual);
    }
    if (!record.noPreview) {
      item.append(actionButton(record, 'preview', 'Remove preview', 'Remove preview of short link', async () => {
        const outcome = await removeShortLinkPreview(record.id, record.deleteToken);
        if (outcome === 'failed') { status.textContent = 'Could not remove the preview. Try again.'; return; }
        if (outcome === 'gone') { takeOff(record.id, GONE_TEXT); return; }
        forgetShortLinkPreview(record.id);
        // The server gives the same answer when there was no preview to remove.
        status.textContent = record.previewTitle === undefined
          ? 'The link has no public preview now and still opens. Sites that already showed one may keep it for a while.'
          : 'Preview removed. The link still opens. Sites that already showed the preview may keep it for a while.';
        render();
        if (focusLost()) focus(list.querySelector<HTMLElement>(`[data-link-action="${record.id}:delete"]`) ?? summary);
      }));
    }
    item.append(actionButton(record, 'delete', 'Delete', 'Delete short link', async () => {
      const outcome = await deleteCreatedShortLink(record.id, record.deleteToken);
      if (outcome === 'failed') { status.textContent = 'The short link could not be deleted right now. Try again.'; return; }
      takeOff(record.id, outcome === 'deleted' ? 'Short link deleted. It no longer opens.' : GONE_TEXT);
    }));
    return item;
  };

  function render(): void {
    const records = listCreatedShortLinks();
    // Another window may change the list while a button here has focus.
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.linkAction : undefined;
    empty.hidden = records.length > 0;
    list.hidden = records.length === 0;
    list.replaceChildren(...records.map(row));
    if (focused) focus(list.querySelector<HTMLElement>(`[data-link-action="${focused}"]`));
  }

  render();
  // Links are made in Share, possibly in another window: read the list again when it or Documents
  // opens and when another window changes it.
  section.addEventListener('toggle', () => { if (section.open) render(); });
  if (menu) new MutationObserver(() => { if (!menu.hidden) { status.textContent = ''; render(); } }).observe(menu, { attributes: true, attributeFilter: ['hidden'] });
  addEventListener('storage', (event) => { if (event.key === null || event.key === CREATED_SHORT_LINKS_STORAGE) render(); });
}
