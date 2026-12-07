/** Settings → Account: browser-owned short-link management, with no sign-in requirement (#483). */
import { deleteShortLink, forgetCreatedShortLink, listCreatedShortLinks, readOwnerKey, writeOwnerKey, CREATED_SHORT_LINKS_STORAGE, OWNER_KEY_STORAGE } from '../editor/short-link';
import { accountSettingsGroup } from './account-settings-group';

function describeExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return 'Never expires.';
  return `Expires ${new Date(expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.`;
}

export function installShortLinkSettings(): void {
  const panel = document.querySelector<HTMLElement>('#settings-panel');
  if (!panel || panel.querySelector('#short-link-settings')) return;
  const group = accountSettingsGroup(panel);
  const section = document.createElement('div');
  section.id = 'short-link-settings';
  const hint = document.createElement('p');
  hint.className = 'setting-note';
  hint.textContent = 'Manage short links made in this browser. No sign-in is needed. This list keeps deletion tokens, not document text or link keys.';
  const status = document.createElement('p');
  status.id = 'short-link-settings-status';
  status.setAttribute('role', 'status');
  // Owner key: lets the site owner make links that never expire. Kept only in this browser.
  const owner = document.createElement('details');
  owner.className = 'share-short-owner';
  const ownerSummary = document.createElement('summary');
  ownerSummary.id = 'share-short-owner-toggle';
  ownerSummary.textContent = 'Owner key';
  const ownerHint = document.createElement('p');
  ownerHint.textContent = 'For the owner of this TypeBridge site: the owner key allows links that never expire. It is kept only in this browser and is never put in a link.';
  const ownerLabel = document.createElement('label');
  ownerLabel.htmlFor = 'share-short-owner-key';
  ownerLabel.textContent = 'Owner key';
  const ownerInput = document.createElement('input');
  ownerInput.type = 'password';
  ownerInput.id = 'share-short-owner-key';
  ownerInput.autocomplete = 'off';
  ownerInput.spellcheck = false;
  ownerInput.value = readOwnerKey();
  const ownerSave = document.createElement('button');
  ownerSave.type = 'button';
  ownerSave.id = 'share-short-owner-save';
  ownerSave.textContent = 'Save key';
  ownerSave.addEventListener('click', () => {
    const value = ownerInput.value.trim();
    status.textContent = writeOwnerKey(value)
      ? value
        ? 'Owner key saved in this browser.'
        : 'Owner key removed from this browser.'
      : 'The owner key could not be saved: this browser blocks site storage.';
  });
  owner.append(ownerSummary, ownerHint, ownerLabel, ownerInput, ownerSave);

  const madeDisclosure = document.createElement('details');
  madeDisclosure.className = 'share-short-made';
  const madeSummary = document.createElement('summary');
  madeSummary.id = 'share-short-made-toggle';
  const madeList = document.createElement('ul');
  madeList.id = 'share-short-made-list';
  madeDisclosure.append(madeSummary, madeList);
  const deleteRecord = async (id: string, deleteToken: string, button: HTMLButtonElement): Promise<void> => {
    button.disabled = true;
    const deleted = await deleteShortLink(id, deleteToken);
    button.disabled = false;
    if (!deleted) {
      status.textContent = 'The short link could not be deleted right now. Try again.';
      return;
    }
    const restoreFocus = document.activeElement === button;
    forgetCreatedShortLink(id);
    status.textContent = 'Short link deleted. It no longer opens.';
    refresh();
    if (restoreFocus) madeSummary.focus();
  };
  const refresh = (): void => {
    const records = listCreatedShortLinks();

    madeSummary.textContent = `Short links made in this browser (${records.length})`;
    madeList.replaceChildren(
      ...records.map((record) => {
        const item = document.createElement('li');
        const label = document.createElement('span');
        const created = new Date(record.createdAt).toLocaleString(undefined, {
          dateStyle: 'medium',
          timeStyle: 'short',
        });
        label.textContent = `…/s/#${record.id} · made ${created} · ${describeExpiry(record.expiresAt)}`;
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Delete';
        button.setAttribute('aria-label', `Delete short link ${record.id}`);
        button.addEventListener('click', () => {
          void deleteRecord(record.id, record.deleteToken, button);
        });
        item.append(label, ' ', button);
        return item;
      }),
    );
  };

  section.append(hint, owner, madeDisclosure, status);
  group.append(section);
  const update = (): void => {
    ownerInput.value = readOwnerKey();
    refresh();
  };
  panel.addEventListener('typebridge-settings-open', update);
  window.addEventListener('typebridge-short-links-changed', refresh);
  window.addEventListener('storage', event => {
    if (event.key === OWNER_KEY_STORAGE || event.key === null) ownerInput.value = readOwnerKey();
    if (event.key === CREATED_SHORT_LINKS_STORAGE || event.key === null) refresh();
  });
  update();
}
