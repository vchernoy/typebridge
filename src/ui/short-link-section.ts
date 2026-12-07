/**
 * Share dialog → Short link (#425): an explicit, opt-in upload of an encrypted copy. Shown only
 * when the short-link API is configured and the person chooses Short link (#481). Nothing is sent
 * until Create and copy is pressed.
 */
import { sharePayloadFromHash } from '../editor/share-link';
import type { ShortLinkAccountApi } from '../view/embed-api';
import {
  createShortLink, deleteShortLink, forgetCreatedShortLink, listCreatedShortLinks, readOwnerKey, rememberCreatedShortLink, writeOwnerKey,
  DEFAULT_EXPIRY_DAYS, FREE_EXPIRY_DAYS, type CreateFailure, type ShortExpiry,
} from '../editor/short-link';

export const SHORT_LINK_PRIVACY_TEXT = 'Uploads an encrypted copy of this document to the TypeBridge server. The key stays in the link, so the server cannot read the text, but anyone with the full link can until it expires.';

const FAILURES: Record<CreateFailure, string> = {
  'not-compact': 'A short link is unavailable for this document right now. Use the long link above.',
  'too-large': 'This document is too large for a short link. Use the long link above.',
  'rate-limited': 'Too many short links were made from this network just now. Try again in a minute.',
  'owner-key': 'The owner key was not accepted. Check it under Owner key, or clear it.',
  'signed-out': 'Your sign-in has ended. Sign in again in Settings → Account, or choose a shorter expiry.',
  expiry: 'This expiry is not available. Choose another.',
  offline: 'The server could not be reached. Check your connection, or use the long link above.',
  failed: 'The short link could not be made right now. Try again, or use the long link above.',
};

function describeExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return 'Never expires.';
  return `Expires ${new Date(expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.`;
}

const isFree = (choice: ShortExpiry): boolean => (FREE_EXPIRY_DAYS as readonly ShortExpiry[]).includes(choice);

export function createShortLinkSection(deps: {
  longUrl: () => string;
  base: () => string;
  /** The signed-in account's allowance (#435), if this build has accounts. */
  account?: () => ShortLinkAccountApi | null;
}): { element: HTMLElement; invalidate: () => void; activate: () => void } {
  // The dialog shows this panel when Short link is chosen; the privacy text is the dialog's.
  const section = document.createElement('div');
  section.className = 'share-short-panel';
  section.hidden = true;

  const expiryLabel = document.createElement('label');
  expiryLabel.htmlFor = 'share-short-expiry';
  expiryLabel.textContent = 'Expires in';
  const expiry = document.createElement('select');
  expiry.id = 'share-short-expiry';
  // Expiries beyond the free ones: from the owner key, or from the signed-in account's plan.
  let accountChoices: ShortExpiry[] = [];
  const fillExpiry = (): void => {
    const previous = expiry.value;
    expiry.replaceChildren();
    const extra = [...(readOwnerKey() ? ['never' as const] : []), ...accountChoices].filter((choice) => !isFree(choice));
    const choices: ShortExpiry[] = [...FREE_EXPIRY_DAYS, ...new Set(extra)];
    for (const choice of choices) {
      const option = document.createElement('option');
      option.value = String(choice);
      option.textContent = choice === 'never' ? 'Never' : choice === 1 ? '1 day' : `${choice} days`;
      expiry.append(option);
    }
    expiry.value = choices.map(String).includes(previous) ? previous : String(DEFAULT_EXPIRY_DAYS);
  };
  fillExpiry();
  // Asked only when Short link is chosen, and only of a signed-in account (one API request).
  const activate = (): void => {
    const account = deps.account?.();
    if (!account) return;
    void account.expiries().then((choices) => {
      accountChoices = choices ?? [];
      fillExpiry();
    });
  };

  const create = document.createElement('button');
  create.type = 'button';
  create.id = 'share-short-create';
  create.textContent = 'Create and copy';
  const createRow = document.createElement('div');
  createRow.className = 'share-short-create-row';
  createRow.append(expiryLabel, expiry, create);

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

  const status = document.createElement('p');
  status.className = 'share-short-status';
  status.id = 'share-short-status';
  status.setAttribute('aria-live', 'polite');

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
      ? value ? 'Owner key saved in this browser.' : 'Owner key removed from this browser.'
      : 'The owner key could not be saved: this browser blocks site storage.';
    fillExpiry();
  });
  owner.append(ownerSummary, ownerHint, ownerLabel, ownerInput, ownerSave);

  // Every short link made in this browser stays deletable here, whatever happened to the dialog
  // since (#431 review): the list is rebuilt from the saved delete tokens.
  const madeDisclosure = document.createElement('details');
  madeDisclosure.className = 'share-short-made';
  const madeSummary = document.createElement('summary');
  madeSummary.id = 'share-short-made-toggle';
  const madeList = document.createElement('ul');
  madeList.id = 'share-short-made-list';
  madeDisclosure.append(madeSummary, madeList);
  const deleteRecord = async (id: string, deleteToken: string, button: HTMLButtonElement): Promise<boolean> => {
    button.disabled = true;
    const deleted = await deleteShortLink(id, deleteToken);
    button.disabled = false;
    if (!deleted) { status.textContent = 'The short link could not be deleted right now. Try again.'; return false; }
    forgetCreatedShortLink(id);
    if (made?.id === id) invalidate();
    status.textContent = 'Short link deleted. It no longer opens.';
    renderMade();
    return true;
  };
  const renderMade = (): void => {
    const records = listCreatedShortLinks();
    madeDisclosure.hidden = records.length === 0;
    madeSummary.textContent = `Short links made in this browser (${records.length})`;
    madeList.replaceChildren(...records.map((record) => {
      const item = document.createElement('li');
      const label = document.createElement('span');
      const created = new Date(record.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
      label.textContent = `…/s/#${record.id} · made ${created} · ${describeExpiry(record.expiresAt)}`;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Delete';
      button.setAttribute('aria-label', `Delete short link ${record.id}`);
      button.addEventListener('click', () => { void deleteRecord(record.id, record.deleteToken, button); });
      item.append(label, ' ', button);
      return item;
    }));
  };

  let generation = 0;
  let made: { id: string; deleteToken: string } | undefined;
  const invalidate = (): void => {
    generation++;
    made = undefined;
    result.hidden = true;
    link.value = '';
    create.disabled = false;
    status.textContent = '';
  };

  create.addEventListener('click', async () => {
    const current = ++generation;
    const longUrl = deps.longUrl();
    const payload = longUrl ? sharePayloadFromHash(new URL(longUrl).hash) : undefined;
    if (!payload) { status.textContent = FAILURES['not-compact']; return; }
    create.disabled = true;
    status.textContent = 'Uploading encrypted copy…';
    const expires: ShortExpiry = expiry.value === 'never' ? 'never' : Number(expiry.value);
    // A saved owner key goes with every link, as before. The account's session token goes only
    // with an expiry beyond the free ones, so a signed-in person's free links stay anonymous.
    const ownerKey = readOwnerKey() || undefined;
    let sessionToken: string | undefined;
    if (!ownerKey && !isFree(expires)) {
      // The sign-in service may fail to refresh the token (offline): nothing is uploaded then.
      sessionToken = await Promise.resolve(deps.account?.()?.token()).then((token) => token ?? undefined, () => undefined);
      if (!sessionToken) {
        if (current !== generation) return;
        create.disabled = false;
        status.textContent = FAILURES['signed-out'];
        return;
      }
    }
    // The dialog may have moved on while the token was fetched: then upload nothing.
    if (current !== generation) return;
    const outcome = await createShortLink({ payload, base: deps.base(), expires, ownerKey, sessionToken });
    // An upload that succeeded is on the server even if the dialog moved on meanwhile: keep its
    // delete token first, and delete it outright if the token cannot be kept (#431 review).
    const kept = outcome.ok && rememberCreatedShortLink({ id: outcome.id, deleteToken: outcome.deleteToken, expiresAt: outcome.expiresAt, createdAt: Date.now() });
    if (current !== generation) {
      if (outcome.ok && !kept) void deleteShortLink(outcome.id, outcome.deleteToken);
      renderMade();
      return;
    }
    create.disabled = false;
    if (!outcome.ok) { status.textContent = FAILURES[outcome.reason]; return; }
    made = { id: outcome.id, deleteToken: outcome.deleteToken };
    link.value = outcome.url;
    result.hidden = false;
    const ready = `Short link ready. ${describeExpiry(outcome.expiresAt)}${kept ? '' : ' This browser blocks site storage, so it can be deleted only while this dialog is open.'}`;
    status.textContent = ready;
    renderMade();
    // Create and copy: one action from choosing an expiry to a link on the clipboard (#481). If
    // the person switched back to Full link meanwhile, keep the result but leave their clipboard
    // and focus alone (#482 review).
    if (section.hidden) return;
    try {
      await navigator.clipboard.writeText(outcome.url);
      if (current === generation) status.textContent = `${ready} Copied.`;
    } catch {
      if (current !== generation || section.hidden) return;
      link.focus();
      link.select();
      status.textContent = `${ready} Copy unavailable: the link is selected; use your device’s copy command.`;
    }
  });

  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link.value);
      status.textContent = 'Short link copied.';
    } catch {
      link.focus();
      link.select();
      status.textContent = 'Copy unavailable. The link is selected; use your device’s copy command.';
    }
  });

  remove.addEventListener('click', () => {
    if (made) void deleteRecord(made.id, made.deleteToken, remove);
  });

  renderMade();
  section.append(createRow, result, status, madeDisclosure, owner);
  return { element: section, invalidate, activate };
}
