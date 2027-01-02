/**
 * Share → Full link or Short link: one link, two kinds (#481). The full link is the default and uploads
 * nothing; a short link uploads an encrypted copy only when the person asks. The privacy text follows
 * the choice. Without the short-link API there is only the full link.
 */
import type { ShareFullLink } from './share-full-link';
import { SHORT_LINK_PRIVACY_TEXT, type createShortLinkSection } from './short-link-section';

// Where the document is kept, whether opening it needs the internet and who can read it (#568). Keep this
// and SHORT_LINK_PRIVACY_TEXT short: Copy link stays on a phone screen without scrolling (#351).
export const SHARE_PRIVACY_TEXT = 'Anyone with the link can read this document. It is stored in the link; nothing is uploaded. Opening usually needs the internet. The link stays in browser history and where you paste it.';

/** The choice, the privacy text and the panels of both kinds, in the dialog's order. */
export function createShareLinkKind(
  full: Pick<ShareFullLink, 'label' | 'panel'>, short: Pick<ReturnType<typeof createShortLinkSection>, 'element' | 'activate'> | undefined,
): HTMLElement[] {
  const privacy = document.createElement('p');
  privacy.id = 'share-privacy';
  privacy.textContent = SHARE_PRIVACY_TEXT;
  if (!short) return [privacy, full.label, full.panel];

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
  // The visible choice says which link this is, so the label names the full link for screen readers.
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
  show();
  return [kind, privacy, full.label, full.panel, short.element];
}
