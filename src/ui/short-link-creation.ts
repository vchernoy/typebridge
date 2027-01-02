/**
 * Share → Short link → Create and copy (#425): uploads the encrypted copy, keeps its delete token,
 * sets a long expiry and the preview card, then copies the link. No DOM of its own: it reads the
 * choices from the other parts of the panel and reports through them. Only the latest request may
 * show anything; a link whose request was overtaken is kept in Shared by me or deleted.
 */
import { sharePayloadFromHash } from '../editor/share-link';
import type { ShortLinkAccountApi } from '../view/embed-api';
import {
  createShortLink, setShortLinkExpiry, keepDiscarding, retryPendingDiscards, uploadPreviewImage, readOwnerKey, rememberCreatedShortLink,
  type CreatedShort, type CreatedShortLink, type CreateFailure, type LinkPreviewText, type ShortExpiry,
} from '../editor/short-link';
import { sharedRemovalToken } from '../editor/shared-invalidation';
import { describeShortLinkExpiry as describeExpiry, UNCONFIRMED_EXPIRY_TEXT } from './shared-by-me';
import { isFree } from './short-link-expiry';
import type { ShortLinkPreview } from './short-link-preview';
import type { ShortLinkResult } from './short-link-result';

const FAILURES: Record<CreateFailure, string> = {
  'not-compact': 'A short link is unavailable for this document right now. Use the long link above.',
  'too-large': 'This document is too large for a short link. Use the long link above.',
  'rate-limited': 'Too many short links were made from this network just now. Try again in a minute.',
  'daily-limit': 'Short links are busy today. Use a full link instead.',
  'owner-key': 'The owner key was not accepted. Check it in Settings → Short links, or clear it.',
  'signed-out': 'Your sign-in has ended. Sign in again in Settings → Account, or choose a shorter expiry.',
  expiry: 'This expiry is not available. Choose another.',
  preview: 'The link preview was not accepted. Sign in again, or shorten the preview text.',
  offline: 'The server could not be reached. Check your connection, or use the long link above.',
  failed: 'The short link could not be made right now. Try again, or use the long link above.',
};

export type ShortLinkCreationHooks = {
  longUrl: () => string;
  base: () => string;
  /** The signed-in account's allowance (#435), if this build has accounts. */
  account?: () => ShortLinkAccountApi | null;
  /**
   * What this browser may keep so that the link can be copied later (#568): its title and document.
   * Nothing for a private document or in Private session; then only the id and delete token are kept.
   */
  keep?: () => { title: string; documentId?: string } | undefined;
};

export type ShortLinkCreationDeps = ShortLinkCreationHooks & {
  /** Hidden while the person has Full link chosen; not connected once the dialog is closed. */
  panel: Pick<HTMLElement, 'hidden' | 'isConnected'>;
  chosenExpiry: () => ShortExpiry;
  preview: Pick<ShortLinkPreview, 'chosen' | 'cardFor' | 'focusTitle'>;
  result: Pick<ShortLinkResult, 'hold' | 'show' | 'selectLink'>;
  setBusy: (busy: boolean) => void;
  announce: (text: string) => void;
};

export type ShortLinkCreation = {
  create: () => Promise<void>;
  /** Overtakes the request in flight, if any: it shows nothing more. */
  cancel: () => void;
};

/** What is kept in Documents → Shared by me about a link, besides its id, delete token and expiry. */
type Listed = Omit<CreatedShortLink, 'id' | 'deleteToken' | 'expiresAt'>;

type Upload = {
  outcome: CreatedShort;
  expires: ShortExpiry;
  linkPreview: LinkPreviewText | undefined;
  ownerKey: string | undefined;
  /** The link was made for one day and gets its chosen expiry afterwards. */
  staged: boolean;
  listed: Listed;
  kept: boolean;
};

export function createShortLinkCreation(deps: ShortLinkCreationDeps): ShortLinkCreation {
  const { panel, preview, result, announce } = deps;
  let generation = 0;

  /** Undefined also when the sign-in service fails to refresh the token (offline). */
  const accountToken = (): Promise<string | undefined> =>
    Promise.resolve(deps.account?.()?.token()).then((token) => token ?? undefined, () => undefined);

  /** Deletes a link whose token could not be kept; says so while the dialog can show it. */
  const discardUnkept = async (id: string, deleteToken: string): Promise<void> => {
    if (await keepDiscarding(id, deleteToken)) return;
    if (!panel.hidden && panel.isConnected) announce('A link this browser could not keep has not been deleted yet. TypeBridge keeps trying while this page is open.');
  };

  /** What to upload; undefined when it cannot be sent, and then the status says why. */
  const readChoices = (): { payload: string; expires: ShortExpiry; linkPreview: LinkPreviewText | undefined } | undefined => {
    const longUrl = deps.longUrl();
    const payload = longUrl ? sharePayloadFromHash(new URL(longUrl).hash) : undefined;
    if (!payload) { announce(FAILURES['not-compact']); return undefined; }
    deps.setBusy(true);
    announce('Uploading encrypted copy…');
    const expires = deps.chosenExpiry();
    const linkPreview = preview.chosen();
    if (linkPreview === 'empty') {
      deps.setBusy(false);
      announce('Enter a preview title, or turn off the link preview.');
      preview.focusTitle();
      return undefined;
    }
    return { payload, expires, linkPreview };
  };

  const create = async (): Promise<void> => {
    const current = ++generation;
    void retryPendingDiscards();
    const choices = readChoices();
    if (!choices) return;
    const { payload, expires, linkPreview } = choices;
    // A saved owner key goes with every link, as before. The account's session token goes only
    // with an expiry beyond the free ones or a public preview, so other free links stay anonymous.
    const ownerKey = readOwnerKey() || undefined;
    let sessionToken: string | undefined;
    if (!ownerKey && (!isFree(expires) || linkPreview)) {
      // The sign-in service may fail to refresh the token (offline): nothing is uploaded then.
      sessionToken = await accountToken();
      if (!sessionToken) {
        if (current !== generation) return;
        deps.setBusy(false);
        announce(FAILURES['signed-out']);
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
    const listed: Listed = {
      createdAt,
      ...(linkPreview ? { previewTitle: keep ? linkPreview.title : '' } : { noPreview: true as const }),
      ...(outcome.ok && keep ? { url: outcome.url, ...keep } : {}),
    };
    const kept = outcome.ok && rememberCreatedShortLink({ id: outcome.id, deleteToken: outcome.deleteToken, expiresAt: outcome.expiresAt, ...listed });
    if (current !== generation) {
      if (outcome.ok && !kept) void discardUnkept(outcome.id, outcome.deleteToken);
      return;
    }
    deps.setBusy(false);
    if (!outcome.ok) { announce(FAILURES[outcome.reason]); return; }
    // Storage failed after the preview was offered: a public preview is never left undeletable.
    if (linkPreview && !kept) {
      announce('This browser could not keep the link’s delete token, so the link with a public preview was not kept. Allow site data for TypeBridge and try again.');
      await discardUnkept(outcome.id, outcome.deleteToken);
      return;
    }
    await finish(current, { outcome, expires, linkPreview, ownerKey, staged, listed, kept });
  };

  /** Puts the outcome of the extension into the record marked before it; returns what to say about the expiry. */
  const recordExpiry = (
    record: Omit<CreatedShortLink, 'expiresAt'>, oneDay: number | null, guarded: boolean, extended: Awaited<ReturnType<typeof setShortLinkExpiry>>,
  ): string => {
    if (extended.ok) {
      // If this write fails, the marked record stays: listed, never pruned, still deletable.
      rememberCreatedShortLink({ ...record, expiresAt: extended.expiresAt });
      return describeExpiry(extended.expiresAt);
    }
    // No answer, or a server error: the server may have extended the link. The marked record stays.
    if (extended.unknown) return `${UNCONFIRMED_EXPIRY_TEXT} It stays in Documents → Shared by me, where you can delete it.`;
    // Refused, or never asked: the link keeps its one day. The record goes back to that expiry;
    // if that write fails, the marked record (no expiry) is the safe one to keep.
    if (guarded) rememberCreatedShortLink({ ...record, expiresAt: oneDay });
    return `${describeExpiry(oneDay)} The longer expiry could not be set, so it expires in 1 day; make a new link to try again.`;
  };

  /** The link is made, and kept or free of a preview: its expiry and card, then show and copy it. */
  const finish = async (current: number, { outcome, expires, linkPreview, ownerKey, staged, listed, kept }: Upload): Promise<void> => {
    result.hold({ id: outcome.id, deleteToken: outcome.deleteToken });
    let expiryText = describeExpiry(outcome.expiresAt);
    if (staged) {
      announce('Setting the expiry…');
      const record = { id: outcome.id, deleteToken: outcome.deleteToken, ...listed };
      const bearer = ownerKey ?? (await accountToken());
      // Before the extension is asked for, the kept record already treats the link as one that may
      // never expire, and is checked: whatever becomes of the request, Documents → Shared by me keeps
      // listing the link with its delete token (#521 review).
      const guarded = !!bearer && rememberCreatedShortLink({ ...record, expiresAt: null, expiryUnconfirmed: true });
      const extended = bearer && guarded ? await setShortLinkExpiry(outcome.id, expires, { bearer }) : ({ ok: false, unknown: false } as const);
      expiryText = recordExpiry(record, outcome.expiresAt, guarded, extended);
      if (current !== generation) return; // Kept (staged links reach here only when kept): it stays listed.
    }
    // The card goes up before the link is copied, so a site that reads it at once finds it.
    let cardNote = '';
    if (linkPreview) {
      announce('Uploading the link card…');
      const png = await preview.cardFor(linkPreview);
      const uploaded = png ? await uploadPreviewImage(outcome.id, outcome.deleteToken, png) : false;
      // Moved on during the card upload: a preview link reaches here only with its delete token kept
      // (an unkept one was deleted above), so it stays listed in Documents → Shared by me (#520, #521).
      if (current !== generation) return;
      if (!uploaded) cardNote = ' The card image could not be uploaded; sites show the title with the TypeBridge logo.';
    }
    result.show(outcome.url);
    await copyReady(current, outcome.url, `Short link ready. ${expiryText}${cardNote}${kept ? '' : ' This browser blocks site storage, so it can be deleted only while this dialog is open.'}`);
  };

  const copyReady = async (current: number, url: string, ready: string): Promise<void> => {
    announce(ready);
    // Create and copy: one action from choosing an expiry to a link on the clipboard (#481). If
    // the person switched back to Full link meanwhile, keep the result but leave their clipboard
    // and focus alone (#482 review).
    if (panel.hidden) return;
    try {
      await navigator.clipboard.writeText(url);
      if (current === generation) announce(`${ready} Copied.`);
    } catch {
      if (current !== generation || panel.hidden) return;
      result.selectLink();
      announce(`${ready} Copy unavailable: the link is selected; use your device’s copy command.`);
    }
  };

  return { create, cancel: () => { generation++; } };
}
