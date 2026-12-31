/**
 * Share dialog → Short link (#425): an explicit, opt-in upload of an encrypted copy. Shown only
 * when the short-link API is configured and the person chooses Short link (#481). Nothing is sent
 * until Create and copy is pressed.
 *
 * This module puts the panel together: short-link-expiry.ts (Expires in), short-link-preview.ts
 * (the public preview), short-link-sign-in.ts, short-link-creation.ts (Create and copy) and
 * short-link-result.ts (the link made).
 */
import { retryPendingDiscards, type ShortExpiry } from '../editor/short-link';
import type { ShortLinkAccountApi } from '../view/embed-api';
import { createShortLinkCreation, type ShortLinkCreationHooks } from './short-link-creation';
import { createShortLinkExpiry } from './short-link-expiry';
import { createShortLinkPreview, type ShortLinkPreviewDeps } from './short-link-preview';
import { createShortLinkResult } from './short-link-result';
import { createShortLinkSignIn, type ShortLinkSignInDeps } from './short-link-sign-in';

export const SHORT_LINK_PRIVACY_TEXT = 'Uploads an encrypted copy of this document, kept on the TypeBridge server until it expires or you delete it. The server has no key to read it; anyone with the link can. Opening needs the internet.';

export type ShortLinkSectionDeps = ShortLinkCreationHooks & ShortLinkPreviewDeps & Pick<ShortLinkSignInDeps, 'requestSignIn'>;

export function createShortLinkSection(deps: ShortLinkSectionDeps): { element: HTMLElement; invalidate: () => void; activate: () => void } {
  // The dialog shows this panel when Short link is chosen; the privacy text is the dialog's.
  const section = document.createElement('div');
  section.className = 'share-short-panel';
  section.hidden = true;

  const status = document.createElement('p');
  status.className = 'share-short-status';
  status.id = 'share-short-status';
  status.setAttribute('aria-live', 'polite');
  const announce = (text: string): void => { status.textContent = text; };

  const create = document.createElement('button');
  create.type = 'button';
  create.id = 'share-short-create';
  create.textContent = 'Create and copy';
  const setBusy = (busy: boolean): void => { create.disabled = busy; };

  // Links made here are listed in Documents → Shared by me (#568).
  const manage = document.createElement('p');
  manage.className = 'share-short-manage';
  manage.textContent = 'Short links you make are listed in Documents → Shared by me, where you can copy or delete them later. For that, this browser keeps the whole link and the title, except for private documents, in Private session and, for a link made on a shared page, when remembering shared documents is off; those can only be deleted.';

  const expiry = createShortLinkExpiry();
  const preview = createShortLinkPreview(deps);
  const applyAccountChoices = (choices: ShortExpiry[] | null): void => {
    expiry.setAccountChoices(choices ?? []);
    preview.setSignedIn(choices !== null);
  };
  const loadAccountChoices = async (account: ShortLinkAccountApi): Promise<ShortExpiry[] | null> => {
    const choices = await account.expiries().catch(() => null);
    applyAccountChoices(choices);
    return choices;
  };
  const signIn = createShortLinkSignIn({
    account: deps.account, requestSignIn: deps.requestSignIn, applyAccountChoices, announce, focusExpiry: () => expiry.select.focus(),
  });
  const result = createShortLinkResult({ announce, invalidate: () => invalidate() });
  const creation = createShortLinkCreation({ ...deps, panel: section, chosenExpiry: expiry.chosen, preview, result, setBusy, announce });

  const invalidate = (): void => {
    creation.cancel();
    result.clear();
    setBusy(false);
    announce('');
  };
  // Asked only when Short link is chosen, and only of a signed-in account (one API request).
  const activate = (): void => {
    // The owner key may have been saved in Settings since this dialog was built.
    expiry.refresh();
    preview.refresh();
    void retryPendingDiscards();
    const account = deps.account?.();
    if (!account) return;
    void loadAccountChoices(account).then((choices) => {
      // Not signed in (or the plan is unreadable): offer sign-in where this dialog can do it.
      signIn.offer(account, choices !== null);
    });
  };

  create.addEventListener('click', () => { void creation.create(); });
  // Changing the preview makes a different link.
  preview.onInput(() => { if (result.made()) invalidate(); });

  const createRow = document.createElement('div');
  createRow.className = 'share-short-create-row';
  createRow.append(expiry.label, expiry.select, create);
  section.append(preview.element, createRow, signIn.element, result.element, status, manage);
  return { element: section, invalidate, activate };
}
