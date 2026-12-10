/**
 * The link-preview card (#514 step 2): a 1200×630 PNG with the preview title, drawn in the
 * author's browser and uploaded with the link. The Worker only stores and serves it: rendering
 * text there would not fit the Workers CPU limit. Same look as the site's og-image.png.
 */
export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
const MARGIN = 80;
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const TITLE_SIZES = [76, 68, 60, 54, 48];
const TITLE_LINES = 3;
const DESCRIPTION_SIZE = 34;
const DESCRIPTION_LINES = 2;

/**
 * Breaks text into at most `maxLines` lines no wider than `width`; true in `fits` when nothing was
 * cut. Words longer than a line are split; a cut last line ends with an ellipsis.
 */
export function wrapText(text: string, measure: (line: string) => number, width: number, maxLines: number): { lines: string[]; fits: boolean } {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  const push = (value: string) => { lines.push(value); };
  for (let index = 0; index < words.length; index++) {
    let word = words[index];
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= width) { line = candidate; continue; }
    if (line) push(line);
    // A single word wider than the line: split it by characters.
    while (measure(word) > width) {
      const chars = [...word];
      let cut = chars.length - 1;
      while (cut > 1 && measure(chars.slice(0, cut).join('')) > width) cut--;
      push(chars.slice(0, cut).join(''));
      word = chars.slice(cut).join('');
    }
    line = word;
  }
  if (line) push(line);
  if (lines.length <= maxLines) return { lines, fits: true };
  const kept = lines.slice(0, maxLines);
  let last = `${kept[maxLines - 1]}…`;
  while (measure(last) > width && last.length > 1) last = `${[...last].slice(0, -2).join('')}…`;
  kept[maxLines - 1] = last;
  return { lines: kept, fits: false };
}

/** The largest title size whose lines fit, else the smallest with an ellipsis. */
export function fitTitle(title: string, measureAt: (size: number) => (line: string) => number, width: number): { size: number; lines: string[] } {
  for (const size of TITLE_SIZES) {
    const wrapped = wrapText(title, measureAt(size), width, TITLE_LINES);
    if (wrapped.fits) return { size, lines: wrapped.lines };
  }
  const size = TITLE_SIZES[TITLE_SIZES.length - 1];
  return { size, lines: wrapText(title, measureAt(size), width, TITLE_LINES).lines };
}

const loadImage = (src: string) =>
  new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });

/** Draws the card; null where the browser cannot (no canvas, or toBlob failed). */
export async function renderPreviewCard(text: { title: string; description: string }, logoSrc = '/icon-192.png'): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) return null;
  await document.fonts?.ready;
  context.fillStyle = '#f6f8fc';
  context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  // Brand band along the left edge, in the logo's blue-to-violet.
  const band = context.createLinearGradient(0, 0, 0, CARD_HEIGHT);
  band.addColorStop(0, '#2bb6ff');
  band.addColorStop(0.5, '#3153e9');
  band.addColorStop(1, '#9b3cf5');
  context.fillStyle = band;
  context.fillRect(0, 0, 16, CARD_HEIGHT);

  const width = CARD_WIDTH - 2 * MARGIN;
  const measureAt = (size: number) => (line: string) => {
    context.font = `700 ${size}px ${FONT}`;
    return context.measureText(line).width;
  };
  const title = fitTitle(text.title, measureAt, width);
  const titleLine = Math.round(title.size * 1.18);
  context.font = `${DESCRIPTION_SIZE}px ${FONT}`;
  const description = text.description ? wrapText(text.description, (line) => context.measureText(line).width, width, DESCRIPTION_LINES).lines : [];
  const descriptionLine = Math.round(DESCRIPTION_SIZE * 1.35);
  const blockHeight = title.lines.length * titleLine + (description.length ? 28 + description.length * descriptionLine : 0);
  // Centered in the space above the footer.
  let y = Math.max(MARGIN, Math.round((CARD_HEIGHT - 120 - blockHeight) / 2) + 20);
  context.textBaseline = 'top';
  context.fillStyle = '#1f2433';
  context.font = `700 ${title.size}px ${FONT}`;
  for (const line of title.lines) { context.fillText(line, MARGIN, y); y += titleLine; }
  if (description.length) {
    y += 28;
    context.fillStyle = '#525a70';
    context.font = `${DESCRIPTION_SIZE}px ${FONT}`;
    for (const line of description) { context.fillText(line, MARGIN, y); y += descriptionLine; }
  }

  // Footer: logo and name, like the site's own card.
  const logo = await loadImage(logoSrc);
  const footerY = CARD_HEIGHT - 64 - 44;
  if (logo) context.drawImage(logo, MARGIN, footerY, 64, 64);
  context.fillStyle = '#1f2433';
  context.font = `600 34px ${FONT}`;
  context.textBaseline = 'middle';
  context.fillText('TypeBridge', MARGIN + (logo ? 84 : 0), footerY + 32);

  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
}
