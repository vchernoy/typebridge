/**
 * Documents → Share link… (#39): a dialog that makes a share link for the shown title and
 * text, says plainly what sharing means, and copies the link. The link format and its limits
 * are in editor/share-link.ts; links open on the reading page (read.html).
 *
 * This module puts the dialog together: share-content.ts (what is shared), share-parameters.ts and
 * share-reader-options.ts (the choices), share-opened-link.ts, share-link-kind.ts with
 * share-full-link.ts and short-link-section.ts (the link), share-embed.ts, share-preview.ts and
 * share-sheet.ts (opening and closing).
 */
import type { ShortLinkAccountApi } from '../view/embed-api';
import { shortLinksAvailable, type OpenedShortLink } from '../editor/short-link';
import { makeShareLink, shareContent, TOO_LARGE_TEXT, type ShareSurface } from './share-content';
import { createShareEmbed } from './share-embed';
import { createShareFullLink } from './share-full-link';
import { createShareLinkKind } from './share-link-kind';
import { createOpenedLink } from './share-opened-link';
import { createShareParameters } from './share-parameters';
import { createSharePreview } from './share-preview';
import { createShareReaderOptions } from './share-reader-options';
import { createShareSheet } from './share-sheet';
import { createShortLinkSection } from './short-link-section';

export { SHARE_PRIVACY_TEXT } from './share-link-kind';
export { openedShortExpiry } from './share-opened-link';
export { shareValuesSummary } from './share-parameters';
export { sharePreview } from './share-preview';

export type ShareDialogDeps = {
  /** Title (or the Untitled default) and text currently shown, like Export. */
  surface: () => ShareSurface;
  /** The site root links point to. */
  base: () => string;
  /** The signed-in account's short-link allowance (#435), in builds with accounts. */
  shortLinkAccount?: () => ShortLinkAccountApi | null;
  /** Whether this browser may keep a short link made here and its title, and for which document (#568). */
  keepShortLink?: () => { documentId?: string } | undefined;
  /** Ties a field for document language to the page's typing mode, where the page has one (#632). */
  followTyping?: (field: HTMLInputElement) => void;
  /** Optional visible page typing control inside the public preview fields (#635). */
  typingControl?: () => HTMLElement;
  returnFocus: () => HTMLElement;
  /** Optional page lifecycle guard for asynchronous opening. */
  current?: () => boolean;
  /** Received links may retain a disabled Edit hint that recipients cannot enable. */
  editLocked?: boolean;
  explainMissingInputs?: boolean;
  /** The short link this page was opened from (reading page): offered first, as it is. */
  openedShort?: Pick<OpenedShortLink, 'url' | 'expiresAt'>;
};

export async function openShareDialog(deps: ShareDialogDeps): Promise<void> {
  const surface = deps.surface();
  const shared = shareContent(surface);
  const { title } = shared;
  const parameters = createShareParameters(shared, { explainMissing: deps.explainMissingInputs, previewOpen: surface.previewOpen });
  const options = createShareReaderOptions(shared, deps.editLocked === true);
  const make = (): Promise<string | undefined> => makeShareLink(shared, { ...options.chosen(), parameters: parameters.included() }, deps.base);

  // A link that can't be made now can be tried again in the dialog (#808).
  const first = await make().catch(() => '');
  if (deps.current && !deps.current()) return;
  const content = document.createElement('div');
  content.className = 'share-dialog';
  const sheet = createShareSheet({ content, returnFocus: deps.returnFocus, current: deps.current });
  if (first === undefined) {
    content.textContent = TOO_LARGE_TEXT;
    await sheet.open();
    return;
  }

  const preview = createSharePreview({
    ...shared, view: () => options.chosen().view, heading: () => options.chosen().heading, values: parameters.values,
  });
  const embed = createShareEmbed();
  const full = createShareFullLink({ first, make, title, onChange: embed.show });
  // Short links (#425) appear only when the API is configured.
  const short = shortLinksAvailable() ? createShortLinkSection({
    longUrl: full.url,
    base: deps.base,
    account: deps.shortLinkAccount,
    title: () => deps.surface().title,
    keep: () => {
      const kept = deps.keepShortLink?.();
      return kept && { title, ...kept };
    },
    followTyping: deps.followTyping,
    typingControl: deps.typingControl,
    requestSignIn: sheet.requestSignIn,
  }) : undefined;

  // Any change makes another full link and voids a short link made with the choices before it.
  const remake = (): void => {
    short?.invalidate();
    full.remake();
  };
  parameters.onChange(() => { remake(); void preview.update(); });
  options.onChange({
    edit: remake,
    heading: () => { preview.showTitle(); remake(); },
    view: () => { remake(); void preview.update(); },
  });

  // What the link contains comes first: parameters and reader options change it (#481).
  content.append(
    ...(deps.openedShort ? createOpenedLink(deps.openedShort, title) : []),
    ...parameters.elements, options.element,
    ...createShareLinkKind(full, short),
    embed.element, preview.element,
  );
  await sheet.open(() => {
    full.cancel();
    // An upload still in flight finishes for a dialog nobody can reach: treat it as stale, so it is
    // kept in the made-links list or deleted outright (#431 review).
    short?.invalidate();
    preview.close();
  });
}
