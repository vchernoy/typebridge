/**
 * Export… → Copy for ActivePress (#508): a short confirmation, then the document as one block on
 * the clipboard. Nothing is uploaded or stored, and the text is never logged.
 */
import { activePressBlock, ACTIVEPRESS_MAX_BYTES } from '../editor/activepress-block';
import type { DocumentFormat } from '../editor/document-fields';
import { createEditDiagnostics } from '../view/edit-diagnostics';
import { askConfirmChoice } from './confirm-dialog';

const TITLE = 'Copy for ActivePress';
const NOTE = 'One block for a lesson or site page. Nothing is uploaded.';
export const QUIZ_WARNING = 'This document has a quiz, and ActivePress cannot check answers. Its questions appear there as their source text, with the correct answers visible.';

/** Why the document shown cannot be copied, or '' when it can. */
export function activePressUnavailable(source: { text: string; format?: DocumentFormat }): string {
  if (source.format !== 'markdown') return 'For Markdown documents. Choose Format: Markdown first.';
  return source.text.trim() ? '' : 'The document is empty.';
}

/**
 * Whether a question marker is anywhere in the text, also in a code sample or a sentence: this only
 * decides whether to look closer. Guessing which lines can start one misses some (a footnote's).
 */
export function mayHaveQuiz(text: string): boolean {
  return /:{3,}question\b/.test(text);
}

/**
 * Whether the parsed document has quiz groups. The parser runs in the worker that checks Edit, only
 * for a document that may have a question. When it cannot tell (a broken quiz, no worker), the
 * answer is yes: a warning too many is better than a quiz copied without one.
 */
export function hasQuiz(text: string, createChecker: typeof createEditDiagnostics = createEditDiagnostics): Promise<boolean> {
  if (!mayHaveQuiz(text)) return Promise.resolve(false);
  return new Promise(resolve => {
    createChecker(reply => {
      resolve(reply.kind !== 'result' || reply.quiz === true || reply.messages.some(message => message.severity === 'error'));
    }, 0).check({ text, locale: 'en-US' });
  });
}

function paragraphs(...texts: string[]): HTMLElement {
  const content = document.createElement('div');
  content.className = 'share-dialog';
  for (const text of texts) {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    content.append(paragraph);
  }
  return content;
}

export function setupActivePressCopy(deps: {
  /** Text and format shown in this window, unsaved edits included. */
  exportSurface: () => { text: string; format?: DocumentFormat };
  announce: (text: string, options?: { keepConflict?: boolean }) => void;
}): void {
  const button = document.querySelector<HTMLButtonElement>('#export-activepress')!;
  const note = document.querySelector<HTMLElement>('#export-activepress-note')!;
  const toggle = document.querySelector<HTMLButtonElement>('#export-open')!;
  let busy = false;
  const update = (): void => {
    const reason = activePressUnavailable(deps.exportSurface());
    button.disabled = busy || reason !== '';
    note.textContent = reason || NOTE;
    button.title = reason;
  };
  // Before the menu's own handler opens it and focuses an item: a disabled one is skipped.
  for (const event of ['click', 'keydown']) toggle.addEventListener(event, update, true);

  const returnFocus = document.querySelector<HTMLButtonElement>('#doc-menu-open')!;
  const copy = async (source: { text: string; format?: DocumentFormat }): Promise<void> => {
    const unavailable = activePressUnavailable(source);
    if (unavailable) { deps.announce(`Not copied for ActivePress. ${unavailable}`); return; }
    const made = activePressBlock(source.text);
    if (!made.ok) {
      const limit = ACTIVEPRESS_MAX_BYTES.toLocaleString();
      const message = made.reason === 'too-large'
        ? `This document has ${made.bytes.toLocaleString()} bytes of Markdown. ActivePress accepts at most ${limit} (128 KiB) for one document, also as an asset file. Shorten it, or split it into documents that do not use each other’s values.`
        : `Line ${made.line.toLocaleString()} has a damaged character (NUL or half of an emoji) that cannot be copied unchanged. Delete it and try again.`;
      await askConfirmChoice({ title: TITLE, message, cancelLabel: 'Close', returnFocus });
      return;
    }
    // The check can take seconds, and the page stays editable meanwhile.
    const checking = mayHaveQuiz(source.text);
    if (checking) deps.announce('Checking the document…', { keepConflict: true });
    const quiz = await hasQuiz(source.text);
    if (checking) deps.announce('Document checked.', { keepConflict: true });
    const content = paragraphs(
      `One block for an ActivePress lesson or site page, with ${made.bytes.toLocaleString()} bytes of Markdown.`,
      'Copies your full Markdown, including formulas and comments. Current input values and quiz attempts stay here; values written in the text are part of it. Later edits need another copy.',
      'Keep ActivePress language notes and components outside the block.',
    );
    if (quiz) {
      const warning = document.createElement('p');
      warning.id = 'activepress-quiz-warning';
      warning.className = 'activepress-warning';
      warning.textContent = QUIZ_WARNING;
      content.prepend(warning);
    }
    if (!await askConfirmChoice({ title: TITLE, message: content, confirmLabel: 'Copy block', cancelLabel: 'Cancel', returnFocus })) return;
    try {
      await navigator.clipboard.writeText(made.block);
      deps.announce('Copied. Paste on a blank line in an ActivePress lesson or site page, then preview.');
      return;
    } catch { /* Offered for manual copying below. */ }
    const manual = paragraphs('The browser did not allow copying. The block is selected: use your device’s copy command, then paste on a blank line in an ActivePress lesson or site page and preview.');
    const field = document.createElement('textarea');
    field.id = 'activepress-block';
    field.className = 'activepress-block';
    field.readOnly = true;
    field.rows = 6;
    field.spellcheck = false;
    field.setAttribute('aria-label', 'Block for ActivePress');
    field.value = made.block;
    manual.append(field);
    await askConfirmChoice({ title: TITLE, message: manual, cancelLabel: 'Close', returnFocus, onOpen: () => { field.focus(); field.select(); } });
  };
  button.addEventListener('click', () => {
    if (busy) return;
    busy = true;
    // Captured at the click: the block is what was shown then.
    void copy(deps.exportSurface()).finally(() => { busy = false; update(); });
  });
}
