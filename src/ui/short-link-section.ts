/**
 * Share dialog → Short link (#425): an explicit, opt-in upload of an encrypted copy. Shown only
 * when the short-link API is configured and the person chooses Short link (#481). Nothing is sent
 * until Create and copy is pressed.
 */
import { sharePayloadFromHash } from '../editor/share-link';
import type { ShortLinkAccountApi } from '../view/embed-api';
import {
  canKeepCreatedShortLinks, createShortLink, setShortLinkExpiry, deleteShortLink, keepDiscarding, retryPendingDiscards, uploadPreviewImage, forgetCreatedShortLink, readOwnerKey, rememberCreatedShortLink,
  DEFAULT_EXPIRY_DAYS, FREE_EXPIRY_DAYS, PREVIEW_DESCRIPTION_MAX, PREVIEW_TITLE_MAX, SHORT_LINK_PREVIEW_BASE,
  type CreateFailure, type LinkPreviewText, type ShortExpiry,
} from '../editor/short-link';
import { sharedRemovalToken } from '../editor/shared-invalidation';
import { describeShortLinkExpiry as describeExpiry, UNCONFIRMED_EXPIRY_TEXT } from './shared-by-me';
import { renderPreviewCard } from './preview-card';

export const SHORT_LINK_PRIVACY_TEXT = 'Uploads an encrypted copy of this document, kept on the TypeBridge server until it expires or you delete it. The server has no key to read it; anyone with the link can. Opening needs the internet.';

const FAILURES: Record<CreateFailure, string> = {
  'not-compact': 'A short link is unavailable for this document right now. Use the long link above.',
  'too-large': 'This document is too large for a short link. Use the long link above.',
  'rate-limited': 'Too many short links were made from this network just now. Try again in a minute.',
  'owner-key': 'The owner key was not accepted. Check it in Settings → Short links, or clear it.',
  'signed-out': 'Your sign-in has ended. Sign in again in Settings → Account, or choose a shorter expiry.',
  expiry: 'This expiry is not available. Choose another.',
  preview: 'The link preview was not accepted. Sign in again, or shorten the preview text.',
  offline: 'The server could not be reached. Check your connection, or use the long link above.',
  failed: 'The short link could not be made right now. Try again, or use the long link above.',
};

const isFree = (choice: ShortExpiry): boolean => (FREE_EXPIRY_DAYS as readonly ShortExpiry[]).includes(choice);

/** An image as a `data:` URL; the pages' Content-Security-Policy allows no `blob:` images (#767). */
const dataUrl = (image: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(image);
});

export function createShortLinkSection(deps: {
  longUrl: () => string;
  base: () => string;
  /** The signed-in account's allowance (#435), if this build has accounts. */
  account?: () => ShortLinkAccountApi | null;
  requestSignIn: (run: () => Promise<() => void>) => void;
  /** The document title, offered as the public preview title (#514). */
  title?: () => string;
  /**
   * What this browser may keep so that the link can be copied later (#568): its title and document.
   * Nothing for a private document or in Private session; then only the id and delete token are kept.
   */
  keep?: () => { title: string; documentId?: string } | undefined;
  /** Ties the preview's title and description to the page's typing mode (#632). */
  followTyping?: (field: HTMLInputElement) => void;
  typingControl?: () => HTMLElement;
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
  // Reading page: no Settings, so the dialog offers sign-in itself for the plan's expiries. Nothing
  // loads or is sent until it is pressed; with a session already in this browser it asks nothing.
  const signInRow = document.createElement('p');
  signInRow.className = 'share-short-sign-in';
  signInRow.hidden = true;
  const signInButton = document.createElement('button');
  signInButton.type = 'button';
  signInButton.id = 'share-short-sign-in';
  signInButton.className = 'text-button share-text-button';
  signInButton.textContent = 'Sign in for longer links';
  const signInStatus = document.createElement('span');
  signInStatus.className = 'share-short-sign-in-status';
  signInStatus.setAttribute('aria-live', 'polite');
  signInRow.append(signInButton, signInStatus);
  // Opt-in public preview (#514): only for the owner key or a signed-in account, which the server
  // also requires. Off by default; its text is public, unlike the encrypted document.
  let signedIn = false;
  const preview = document.createElement('div');
  preview.className = 'share-short-preview';
  preview.hidden = true;
  const previewToggle = document.createElement('input');
  previewToggle.type = 'checkbox';
  previewToggle.id = 'share-short-preview';
  const previewLabel = document.createElement('label');
  previewLabel.className = 'share-option';
  previewLabel.append(previewToggle, ' Show title in link previews');
  const previewNote = document.createElement('p');
  previewNote.className = 'share-short-preview-note';
  previewNote.id = 'share-short-preview-note';
  previewNote.textContent = 'Sites and chats where the link is posted show this title and description. They are stored on the TypeBridge server as plain text and are public; the document itself stays encrypted.';
  previewToggle.setAttribute('aria-describedby', previewNote.id);
  const previewFields = document.createElement('div');
  previewFields.className = 'share-short-preview-fields';
  previewFields.hidden = true;
  const typingControl = deps.typingControl?.();
  if (typingControl) previewFields.append(typingControl);
  const textField = (id: string, label: string, max: number) => {
    const wrap = document.createElement('label');
    wrap.htmlFor = id;
    wrap.textContent = label;
    const input = document.createElement('input');
    input.type = 'text';
    input.id = id;
    input.maxLength = max;
    input.spellcheck = true;
    previewFields.append(wrap, input);
    deps.followTyping?.(input);
    return input;
  };
  const previewTitle = textField('share-short-preview-title', 'Preview title', PREVIEW_TITLE_MAX);
  const previewDescription = textField('share-short-preview-description', 'Preview description (optional)', PREVIEW_DESCRIPTION_MAX);
  // The card image (#514 step 2): drawn here, shown as the author types, uploaded with the link.
  const cardImage = document.createElement('img');
  cardImage.id = 'share-short-preview-card';
  cardImage.className = 'share-short-preview-card';
  cardImage.alt = 'Link card preview';
  cardImage.width = 1200;
  cardImage.height = 630;
  cardImage.hidden = true;
  previewFields.append(cardImage);
  let card: { key: string; png: Promise<Blob | null> } | undefined;
  const cardFor = (text: LinkPreviewText): Promise<Blob | null> => {
    const key = JSON.stringify(text);
    if (card?.key !== key) card = { key, png: renderPreviewCard(text).catch(() => null) };
    return card.png;
  };
  let cardTimer: ReturnType<typeof setTimeout> | undefined;
  const showCard = (): void => {
    clearTimeout(cardTimer);
    cardTimer = setTimeout(() => {
      const text = chosenPreview();
      if (!text || text === 'empty') { cardImage.hidden = true; return; }
      void cardFor(text).then(async (png) => {
        const url = png ? await dataUrl(png).catch(() => '') : '';
        if (card?.key !== JSON.stringify(text)) return;
        cardImage.hidden = !url;
        if (url) cardImage.src = url;
      });
    }, 250);
  };
  previewToggle.addEventListener('change', () => {
    previewFields.hidden = !previewToggle.checked;
    if (previewToggle.checked && previewTitle.value.trim() === '') previewTitle.value = (deps.title?.() ?? '').slice(0, PREVIEW_TITLE_MAX);
    showCard();
  });
  previewTitle.addEventListener('input', showCard);
  previewDescription.addEventListener('input', showCard);
  preview.append(previewLabel, previewNote, previewFields);
  // A preview link must stay deletable, so it is offered only where this browser can keep the
  // link's delete token (Documents → Shared by me lists it) (#521).
  const previewBlocked = document.createElement('p');
  previewBlocked.className = 'share-short-preview-note';
  previewBlocked.id = 'share-short-preview-blocked';
  previewBlocked.textContent = 'Unavailable: this browser does not let TypeBridge store data, so a link with a public preview could not be deleted later. Allow site data for TypeBridge to use it.';
  previewBlocked.hidden = true;
  preview.append(previewBlocked);
  const showPreviewOption = (): void => {
    preview.hidden = !SHORT_LINK_PREVIEW_BASE || !(signedIn || readOwnerKey() !== '');
    const blocked = !preview.hidden && !canKeepCreatedShortLinks();
    previewToggle.disabled = blocked;
    previewBlocked.hidden = !blocked;
    if (preview.hidden || blocked) { previewToggle.checked = false; previewFields.hidden = true; }
  };
  /** Deletes a link whose token could not be kept; says so while the dialog can show it. */
  const discardUnkept = async (id: string, deleteToken: string): Promise<void> => {
    if (await keepDiscarding(id, deleteToken)) return;
    if (!section.hidden && section.isConnected) status.textContent = 'A link this browser could not keep has not been deleted yet. TypeBridge keeps trying while this page is open.';
  };
  const chosenPreview = (): LinkPreviewText | undefined | 'empty' => {
    if (preview.hidden || !previewToggle.checked) return undefined;
    const title = previewTitle.value.trim();
    return title === '' ? 'empty' : { title, description: previewDescription.value.trim() };
  };

  const applyAccountChoices = (choices: ShortExpiry[] | null): void => {
    accountChoices = choices ?? [];
    signedIn = choices !== null;
    fillExpiry();
    showPreviewOption();
  };
  const loadAccountChoices = async (account: ShortLinkAccountApi): Promise<ShortExpiry[] | null> => {
    const choices = await account.expiries().catch(() => null);
    applyAccountChoices(choices);
    return choices;
  };
  signInButton.addEventListener('click', () => {
    const account = deps.account?.();
    if (!account?.signIn) return;
    const signIn = account.signIn.bind(account);
    deps.requestSignIn(async () => {
      let authenticated: boolean | 'expired' = false;
      let choices: ShortExpiry[] | null = null;
      try {
        authenticated = await signIn();
        if (authenticated === true) choices = await account.expiries();
      } catch {
        // The restored dialog reports the outcome and lets the reader try again.
      }
      return () => {
        if (choices === null) {
          signInStatus.textContent =
            authenticated === 'expired'
              ? 'Your sign-in expired. Sign in again.'
              : authenticated
                ? 'Signed in, but your plan could not be read. Try again.'
                : 'Sign-in did not finish.';
          signInButton.focus();
          return;
        }
        applyAccountChoices(choices);
        signInRow.hidden = true;
        status.textContent = choices.some((choice) => !isFree(choice))
          ? 'Signed in. Your plan’s expiries are now in the list.'
          : 'Signed in. Your plan allows these expiries.';
        expiry.focus();
      };
    });
  });
  // Asked only when Short link is chosen, and only of a signed-in account (one API request).
  const activate = (): void => {
    // The owner key may have been saved in Settings since this dialog was built.
    fillExpiry();
    showPreviewOption();
    void retryPendingDiscards();
    const account = deps.account?.();
    if (!account) return;
    void loadAccountChoices(account).then((choices) => {
      // Not signed in (or the plan is unreadable): offer sign-in where this dialog can do it.
      signInRow.hidden = choices !== null || !account.signIn || readOwnerKey() !== '';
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

  // Links made here are listed in Documents → Shared by me (#568).
  const manage = document.createElement('p');
  manage.className = 'share-short-manage';
  manage.textContent = 'Short links you make are listed in Documents → Shared by me, where you can copy or delete them later. For that, this browser keeps the whole link and the title, except for private documents, in Private session and, for a link made on a shared page, when remembering shared documents is off; those can only be deleted.';
  const deleteMade = async (id: string, deleteToken: string): Promise<void> => {
    remove.disabled = true;
    const deleted = await deleteShortLink(id, deleteToken);
    remove.disabled = false;
    if (!deleted) { status.textContent = 'The short link could not be deleted right now. Try again.'; return; }
    forgetCreatedShortLink(id);
    if (made?.id === id) invalidate();
    status.textContent = 'Short link deleted. It no longer opens.';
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
    void retryPendingDiscards();
    const longUrl = deps.longUrl();
    const payload = longUrl ? sharePayloadFromHash(new URL(longUrl).hash) : undefined;
    if (!payload) { status.textContent = FAILURES['not-compact']; return; }
    create.disabled = true;
    status.textContent = 'Uploading encrypted copy…';
    const expires: ShortExpiry = expiry.value === 'never' ? 'never' : Number(expiry.value);
    const linkPreview = chosenPreview();
    if (linkPreview === 'empty') {
      create.disabled = false;
      status.textContent = 'Enter a preview title, or turn off the link preview.';
      previewTitle.focus();
      return;
    }
    // A saved owner key goes with every link, as before. The account's session token goes only
    // with an expiry beyond the free ones or a public preview, so other free links stay anonymous.
    const ownerKey = readOwnerKey() || undefined;
    let sessionToken: string | undefined;
    if (!ownerKey && (!isFree(expires) || linkPreview)) {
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
    // A public preview with a long expiry starts as a one-day link and gets its expiry only once the
    // delete token is kept, so it can never outlive both its expiry and every way to delete it (#521).
    const staged = !!linkPreview && !isFree(expires);
    // Clear local data in another tab changes this marker before it erases anything.
    const removal = sharedRemovalToken();
    const outcome = await createShortLink({ payload, base: deps.base(), expires: staged ? 1 : expires, ownerKey, sessionToken, preview: linkPreview });
    // An upload that succeeded is on the server even if the dialog moved on meanwhile: keep its
    // delete token first, and delete it outright if the token cannot be kept (#431 review).
    const createdAt = Date.now();
    // Decided now: the document may have become private, or its data cleared, during the upload (#568).
    const keep = outcome.ok && removal !== undefined && sharedRemovalToken() === removal ? deps.keep?.() : undefined;
    const listed = {
      createdAt,
      ...(linkPreview ? { previewTitle: keep ? linkPreview.title : '' } : { noPreview: true as const }),
      ...(outcome.ok && keep ? { url: outcome.url, ...keep } : {}),
    };
    const kept = outcome.ok && rememberCreatedShortLink({ id: outcome.id, deleteToken: outcome.deleteToken, expiresAt: outcome.expiresAt, ...listed });
    if (current !== generation) {
      if (outcome.ok && !kept) void discardUnkept(outcome.id, outcome.deleteToken);
      return;
    }
    create.disabled = false;
    if (!outcome.ok) { status.textContent = FAILURES[outcome.reason]; return; }
    // Storage failed after the preview was offered: a public preview is never left undeletable.
    if (linkPreview && !kept) {
      status.textContent = 'This browser could not keep the link’s delete token, so the link with a public preview was not kept. Allow site data for TypeBridge and try again.';
      await discardUnkept(outcome.id, outcome.deleteToken);
      return;
    }
    made = { id: outcome.id, deleteToken: outcome.deleteToken };
    let expiryText = describeExpiry(outcome.expiresAt);
    let expiryNote = '';
    if (staged) {
      status.textContent = 'Setting the expiry…';
      const record = { id: outcome.id, deleteToken: outcome.deleteToken, ...listed };
      const bearer = ownerKey ?? (await Promise.resolve(deps.account?.()?.token()).then((value) => value ?? undefined, () => undefined));
      // Before the extension is asked for, the kept record already treats the link as one that may
      // never expire, and is checked: whatever becomes of the request, Documents → Shared by me keeps
      // listing the link with its delete token (#521 review).
      const guarded = !!bearer && rememberCreatedShortLink({ ...record, expiresAt: null, expiryUnconfirmed: true });
      const extended = bearer && guarded ? await setShortLinkExpiry(outcome.id, expires, { bearer }) : ({ ok: false, unknown: false } as const);
      if (extended.ok) {
        outcome.expiresAt = extended.expiresAt;
        expiryText = describeExpiry(extended.expiresAt);
        // If this write fails, the record above stays: listed, never pruned, still deletable.
        rememberCreatedShortLink({ ...record, expiresAt: extended.expiresAt });
      } else if (extended.unknown) {
        // No answer, or a server error: the server may have extended the link. The record above stays.
        expiryText = UNCONFIRMED_EXPIRY_TEXT;
        expiryNote = ' It stays in Documents → Shared by me, where you can delete it.';
      } else {
        // Refused, or never asked: the link keeps its one day. The record goes back to that expiry;
        // if that write fails, the record above (no expiry) is the safe one to keep.
        if (guarded) rememberCreatedShortLink({ ...record, expiresAt: outcome.expiresAt });
        expiryNote = ' The longer expiry could not be set, so it expires in 1 day; make a new link to try again.';
      }
      if (current !== generation) return; // Kept (staged links reach here only when kept): it stays listed.
    }
    // The card goes up before the link is copied, so a site that reads it at once finds it.
    let cardNote = '';
    if (linkPreview) {
      status.textContent = 'Uploading the link card…';
      const png = await cardFor(linkPreview);
      const uploaded = png ? await uploadPreviewImage(outcome.id, outcome.deleteToken, png) : false;
      // Moved on during the card upload: a preview link reaches here only with its delete token kept
      // (an unkept one was deleted above), so it stays listed in Documents → Shared by me (#520, #521).
      if (current !== generation) return;
      if (!uploaded) cardNote = ' The card image could not be uploaded; sites show the title with the TypeBridge logo.';
    }
    link.value = outcome.url;
    result.hidden = false;
    const ready = `Short link ready. ${expiryText}${expiryNote}${cardNote}${kept ? '' : ' This browser blocks site storage, so it can be deleted only while this dialog is open.'}`;
    status.textContent = ready;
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
    if (made) void deleteMade(made.id, made.deleteToken);
  });

  // Changing the preview makes a different link.
  for (const control of [previewToggle, previewTitle, previewDescription]) control.addEventListener('input', () => { if (made) invalidate(); });
  section.append(preview, createRow, signInRow, result, status, manage);
  return { element: section, invalidate, activate };
}
