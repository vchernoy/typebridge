/**
 * Share → handing a link over: to the clipboard, or to the device's own share sheet. Both start inside
 * the person's click, as browsers require, and say how it went beside the button.
 */
export type CopyText = { copied: string; refused: string };

export const LINK_COPY_TEXT: CopyText = {
  copied: 'Link copied.',
  refused: 'Copy unavailable. The link is selected; use your device’s copy command.',
};

/** The button copies what the field shows. Where the browser refuses, the field is selected to copy by hand. */
export function copyOnClick(button: HTMLButtonElement, field: HTMLInputElement | HTMLTextAreaElement, status: HTMLElement, text: CopyText): void {
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(field.value);
      status.textContent = text.copied;
    } catch {
      field.focus();
      field.select();
      status.textContent = text.refused;
    }
  });
}

/**
 * A Share… button for the device's own share sheet (Messages, mail, messengers), only on touch
 * devices: desktop browsers often lack the sheet or refuse it, and Copy link already covers them.
 * Cancelling the sheet is not an error; any other refusal copies the link instead. Without a link
 * (`url` is empty) it does nothing.
 */
export function createSystemShareButton(id: string, url: () => string, title: string, status: HTMLElement): HTMLButtonElement | undefined {
  if (typeof navigator.share !== 'function' || !matchMedia('(pointer: coarse)').matches) return undefined;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = id;
  button.textContent = 'Share…';
  button.addEventListener('click', async () => {
    const target = url();
    if (!target) return;
    status.textContent = '';
    try {
      await navigator.share({ title, url: target });
    } catch (error) {
      if ((error as { name?: string } | null)?.name === 'AbortError') return;
      try {
        await navigator.clipboard.writeText(target);
        status.textContent = LINK_COPY_TEXT.copied;
      } catch {
        status.textContent = 'Sharing is unavailable here. Use Copy link.';
      }
    }
  });
  return button;
}
