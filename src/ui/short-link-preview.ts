/**
 * Share → Short link → Show title in link previews: the opt-in public preview (#514). Only for the
 * owner key or a signed-in account, which the server also requires. Off by default; its text is
 * public, unlike the encrypted document.
 */
import {
  canKeepCreatedShortLinks, readOwnerKey, PREVIEW_DESCRIPTION_MAX, PREVIEW_TITLE_MAX, SHORT_LINK_PREVIEW_BASE,
  type LinkPreviewText,
} from '../editor/short-link';
import { createPreviewCardImage, type PreviewCardImage } from './preview-card-image';

export type ShortLinkPreviewDeps = {
  /** The document title, offered as the public preview title (#514). */
  title?: () => string;
  /** Ties the preview's title and description to the page's typing mode (#632). */
  followTyping?: (field: HTMLInputElement) => void;
  typingControl?: () => HTMLElement;
};

export type ShortLinkPreview = {
  element: HTMLElement;
  /** Offers the preview, or not, for the owner key and site storage as they are now. */
  refresh: () => void;
  setSignedIn: (signedIn: boolean) => void;
  /** The public text; undefined while the preview is off, 'empty' while it has no title. */
  chosen: () => LinkPreviewText | undefined | 'empty';
  cardFor: PreviewCardImage['cardFor'];
  focusTitle: () => void;
  /** Calls `run` whenever the person changes the preview. */
  onInput: (run: () => void) => void;
};

export function createShortLinkPreview(deps: ShortLinkPreviewDeps): ShortLinkPreview {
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
  const chosenPreview = (): LinkPreviewText | undefined | 'empty' => {
    if (preview.hidden || !previewToggle.checked) return undefined;
    const title = previewTitle.value.trim();
    return title === '' ? 'empty' : { title, description: previewDescription.value.trim() };
  };
  const card = createPreviewCardImage(chosenPreview);
  previewFields.append(card.element);
  previewToggle.addEventListener('change', () => {
    previewFields.hidden = !previewToggle.checked;
    if (previewToggle.checked && previewTitle.value.trim() === '') previewTitle.value = (deps.title?.() ?? '').slice(0, PREVIEW_TITLE_MAX);
    card.show();
  });
  previewTitle.addEventListener('input', card.show);
  previewDescription.addEventListener('input', card.show);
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

  return {
    element: preview,
    refresh: showPreviewOption,
    setSignedIn: (value) => {
      signedIn = value;
      showPreviewOption();
    },
    chosen: chosenPreview,
    cardFor: card.cardFor,
    focusTitle: () => previewTitle.focus(),
    onInput: (run) => {
      for (const control of [previewToggle, previewTitle, previewDescription]) control.addEventListener('input', run);
    },
  };
}
