/**
 * The link's card image in the Share dialog (#514 step 2): drawn here by preview-card.ts, shown as
 * the author types, uploaded with the link. One text is drawn once.
 */
import type { LinkPreviewText } from '../editor/short-link';
import { renderPreviewCard } from './preview-card';

/** An image as a `data:` URL; the pages' Content-Security-Policy allows no `blob:` images (#767). */
const dataUrl = (image: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(image);
});

export type PreviewCardImage = {
  element: HTMLImageElement;
  /** The card for `text`, or null where it cannot be drawn. */
  cardFor: (text: LinkPreviewText) => Promise<Blob | null>;
  /** Shows the card for `chosen()` once typing pauses; hides it when there is no text for one. */
  show: () => void;
};

export function createPreviewCardImage(chosen: () => LinkPreviewText | undefined | 'empty'): PreviewCardImage {
  const cardImage = document.createElement('img');
  cardImage.id = 'share-short-preview-card';
  cardImage.className = 'share-short-preview-card';
  cardImage.alt = 'Link card preview';
  cardImage.width = 1200;
  cardImage.height = 630;
  cardImage.hidden = true;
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
      const text = chosen();
      if (!text || text === 'empty') { cardImage.hidden = true; return; }
      void cardFor(text).then(async (png) => {
        const url = png ? await dataUrl(png).catch(() => '') : '';
        if (card?.key !== JSON.stringify(text)) return;
        cardImage.hidden = !url;
        if (url) cardImage.src = url;
      });
    }, 250);
  };

  return { element: cardImage, cardFor, show: showCard };
}
