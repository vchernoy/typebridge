/**
 * Settings → Short links (#481): the site owner's key. The links made in this browser are listed in
 * Documents → Shared by me (ui/shared-by-me.ts, #568).
 * Shown only when the short-link API is configured.
 */
import { readOwnerKey, shortLinksAvailable, writeOwnerKey, OWNER_KEY_STORAGE } from '../editor/short-link';

const ABOUT_TEXT = 'Short links you make in Share are listed in Documents → Shared by me, where you can copy or delete them.';

export function setupShortLinkSettings(panel: HTMLElement | null = document.querySelector('#settings-panel')): void {
  if (!panel || !shortLinksAvailable()) return;
  const heading = document.createElement('h3');
  heading.id = 'settings-short-links-title';
  heading.textContent = 'Short links';
  const group = document.createElement('div');
  group.id = 'settings-short-links';
  group.className = 'settings-group';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-labelledby', heading.id);
  const about = document.createElement('p');
  about.className = 'setting-note';
  about.textContent = ABOUT_TEXT;
  const status = document.createElement('p');
  status.id = 'settings-short-links-status';
  status.setAttribute('role', 'status');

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

  group.append(heading, about, owner, status);
  // After Account when it is there (it inserts itself right after the header, also later).
  const head = panel.querySelector('.settings-head');
  const account = panel.querySelector('#settings-account');
  if (account) account.after(group);
  else if (head) head.after(group);
  else panel.prepend(group);

  const refresh = (): void => { ownerInput.value = readOwnerKey(); };
  refresh();
  // Another window may change the key: read it again when Settings opens and when that happens.
  new MutationObserver(() => { if (!panel.hidden) { status.textContent = ''; refresh(); } }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  addEventListener('storage', (event) => { if (event.key === null || event.key === OWNER_KEY_STORAGE) refresh(); });
}
