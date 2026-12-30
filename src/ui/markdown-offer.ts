/**
 * Plain text has no Preview, so a calculator typed there looks broken (#764). When a plain-text
 * document holds one, offer once to switch it to Markdown and show Preview. The text never changes,
 * and the offer waits for a pause in typing, never appears during IME composition and never takes focus.
 */
import { holdsActiveMarkdown } from '../editor/active-markdown';
import { documentFormat } from '../editor/document-fields';
import type { StoredDraft } from '../editor/indexeddb';

/** Ids of saved documents whose offer was answered, newest last; removed by Clear local data. */
export const MARKDOWN_OFFER_KEY = 'typebridge.markdownOffer.v1';
const ANSWERED_MAX = 200;
const PAUSE_MS = 1000;

/** Answered documents; none when storage is blocked or its value is unusable. */
export function answeredOffers(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(MARKDOWN_OFFER_KEY) ?? '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

/** The oldest answers are dropped first; such a document may be asked about again. */
export function rememberAnsweredOffer(id: string): void {
  const ids = answeredOffers().filter(other => other !== id);
  try { localStorage.setItem(MARKDOWN_OFFER_KEY, JSON.stringify([...ids, id].slice(-ANSWERED_MAX))); }
  catch { /* The window that asked still remembers. */ }
}

export function setupMarkdownOffer(deps: {
  field: HTMLTextAreaElement;
  shown: () => StoredDraft;
  /** This window may change the format of the shown document now. */
  canChangeFormat: () => boolean;
  composing: () => boolean;
  /** False for a private document: its answer then stays in this window's memory. */
  mayRemember: () => boolean;
  /** Make the document Markdown and show Preview. */
  accept: () => void;
  /** Scroll the text to the caret when it is out of view. */
  revealSelection: () => void;
}): { sync: () => void; answered: () => void } {
  const bar = document.querySelector<HTMLElement>('#markdown-offer')!;
  const message = document.querySelector<HTMLElement>('#markdown-offer-text')!;
  const accept = document.querySelector<HTMLButtonElement>('#markdown-offer-accept')!;
  const decline = document.querySelector<HTMLButtonElement>('#markdown-offer-decline')!;
  const answeredHere = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What the pending or last check is for; undefined while this document gets no offer. */
  let source: { id: string; text: string } | undefined;
  let typed = false;

  const mayOffer = (): boolean => {
    const draft = deps.shown();
    return documentFormat(draft) === 'plain' && !answeredHere.has(draft.id) && deps.canChangeFormat();
  };
  const hide = (): void => { bar.hidden = true; message.textContent = ''; };
  function check(): void {
    if (!source || !mayOffer()) return;
    if (deps.composing()) { timer = setTimeout(check, PAUSE_MS); return; }
    if (!holdsActiveMarkdown(source.text) || answeredOffers().includes(source.id)) { hide(); return; }
    if (!bar.hidden) return;
    bar.hidden = false;
    message.textContent = 'This looks like Markdown. Switch and preview?';
    // The bar takes height from the text, which on a phone can hide the line being typed.
    if (typed && document.activeElement === deps.field) deps.revealSelection();
  }
  function sync(): void {
    const next = mayOffer() ? { id: deps.shown().id, text: deps.field.value } : undefined;
    if (next?.id !== source?.id) { hide(); typed = false; }
    if (next && next.id === source?.id && next.text === source.text) return;
    source = next;
    clearTimeout(timer);
    if (source) timer = setTimeout(check, PAUSE_MS);
  }
  function answered(): void {
    const { id } = deps.shown();
    answeredHere.add(id);
    if (deps.mayRemember()) rememberAnsweredOffer(id);
    hide();
  }
  for (const event of ['input', 'historychange']) {
    deps.field.addEventListener(event, () => { sync(); typed = true; });
  }
  accept.addEventListener('click', () => {
    if (!mayOffer() || deps.composing()) return;
    deps.accept();
    // This button is gone now; continue on the switch that leads back to Edit.
    document.querySelector<HTMLButtonElement>('#document-view-preview')!.focus({ preventScroll: true });
  });
  // A pointer leaves the caret where it is, like the editing tools.
  decline.addEventListener('mousedown', event => event.preventDefault());
  decline.addEventListener('click', () => {
    const ownsFocus = bar.contains(document.activeElement);
    answered();
    if (ownsFocus) deps.field.focus({ preventScroll: true });
  });
  return { sync, answered };
}
