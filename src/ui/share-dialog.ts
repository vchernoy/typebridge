/**
 * Documents → Share link… (#39): a dialog that makes a share link for the shown title and
 * text, says plainly what sharing means, and copies the link. The link format and its limits
 * are in editor/share-link.ts; links open on the reading page (read.html).
 */
import type { ShortLinkAccountApi } from '../view/embed-api';
import { askConfirmChoice } from './confirm-dialog';
import { shortLinksAvailable, type OpenedShortLink } from '../editor/short-link';
import { makeShareLink, shareContent, TOO_LARGE_TEXT, type ShareSurface } from './share-content';
import { createShareEmbed } from './share-embed';
import { createShareFullLink } from './share-full-link';
import { createOpenedLink } from './share-opened-link';
import { createShareParameters } from './share-parameters';
import { createSharePreview } from './share-preview';
import { createShareReaderOptions } from './share-reader-options';
import { createShortLinkSection, SHORT_LINK_PRIVACY_TEXT } from './short-link-section';

export { openedShortExpiry } from './share-opened-link';
export { shareValuesSummary } from './share-parameters';
export { sharePreview } from './share-preview';

// Where the document is kept, whether opening it needs the internet and who can read it (#568). Keep this
// and SHORT_LINK_PRIVACY_TEXT short: Copy link stays on a phone screen without scrolling (#351).
export const SHARE_PRIVACY_TEXT = 'Anyone with the link can read this document. It is stored in the link; nothing is uploaded. Opening usually needs the internet. The link stays in browser history and where you paste it.';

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
  const first = await make();
  if (deps.current && !deps.current()) return;
  const content = document.createElement('div');
  content.className = 'share-dialog';
  if (!first) {
    content.textContent = TOO_LARGE_TEXT;
    await askConfirmChoice({ title: 'Share link', message: content, cancelLabel: 'Close', closeInHeader: true, returnFocus: deps.returnFocus() });
    return;
  }

  const privacy = document.createElement('p');
  privacy.textContent = SHARE_PRIVACY_TEXT;

  const preview = createSharePreview({
    ...shared, view: () => options.chosen().view, heading: () => options.chosen().heading, values: parameters.values,
  });

  const embed = createShareEmbed();
  const full = createShareFullLink({ first, make, title, onChange: embed.show });
  // Short links (#425) appear only when the API is configured.
  let closeSheet = new AbortController();
  let signIn: (() => Promise<() => void>) | undefined;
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
    requestSignIn: (run) => {
      // Clerk uses the same confirmation queue. Release Share before opening its prompts.
      signIn = run;
      closeSheet.abort();
    },
  }) : undefined;
  // Any change makes another full link and voids a short link made with the choices before it.
  const remake = (): void => {
    short?.invalidate();
    options.apply();
    full.remake();
  };
  parameters.onChange(() => { remake(); void preview.update(); });
  options.onChange({
    edit: remake,
    heading: () => { preview.showTitle(); remake(); },
    view: () => { remake(); void preview.update(); },
  });

  if (deps.openedShort) content.append(...createOpenedLink(deps.openedShort, title));
  // What the link contains comes first: parameters and reader options change it (#481).
  content.append(...parameters.elements, options.element);

  // One link, two kinds (#481): the full link (default, nothing uploaded) or a short link, which
  // uploads an encrypted copy only when the person asks. The privacy text follows the choice.
  privacy.id = 'share-privacy';
  if (short) {
    const kind = document.createElement('fieldset');
    kind.className = 'share-kind';
    // One compact row, so Copy link stays on a short phone screen without scrolling (#351); the
    // privacy text right below says what each kind means.
    const legend = document.createElement('legend');
    legend.className = 'visually-hidden';
    legend.textContent = 'Link';
    kind.append(legend);
    const choice = (id: string, label: string, checked: boolean): HTMLInputElement => {
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'share-kind';
      input.id = id;
      input.checked = checked;
      const wrapper = document.createElement('label');
      wrapper.className = 'share-kind-option';
      wrapper.append(input, ' ', label);
      kind.append(wrapper);
      return input;
    };
    const fullChoice = choice('share-kind-full', 'Full link', true);
    const shortChoice = choice('share-short-toggle', 'Short link', false);
    full.label.className = 'visually-hidden';
    full.label.textContent = 'Full link address';
    let activated = false;
    const show = (): void => {
      const isShort = shortChoice.checked;
      privacy.textContent = isShort ? SHORT_LINK_PRIVACY_TEXT : SHARE_PRIVACY_TEXT;
      full.panel.hidden = isShort;
      short.element.hidden = !isShort;
      if (isShort && !activated) { activated = true; short.activate(); }
    };
    fullChoice.addEventListener('change', show);
    shortChoice.addEventListener('change', show);
    content.append(kind, privacy, full.label, full.panel, short.element);
    show();
  } else {
    content.append(privacy, full.label, full.panel);
  }
  content.append(embed.element, preview.element);
  try {
    let onOpen: (() => void) | undefined;
    do {
      await askConfirmChoice({
        title: 'Share link', message: content, cancelLabel: 'Close', closeInHeader: true,
        returnFocus: deps.returnFocus(), signal: closeSheet.signal, onOpen,
      });
      if (!signIn) break;
      const run = signIn;
      signIn = undefined;
      onOpen = await run();
      closeSheet = new AbortController();
    } while (!deps.current || deps.current());
  } finally {
    full.cancel();
    // An upload still in flight finishes for a dialog nobody can reach: treat it as stale, so it is
    // kept in the made-links list or deleted outright (#431 review).
    short?.invalidate();
    preview.close();
  }
}
