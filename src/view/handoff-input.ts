/**
 * What a click or a key in the read-only field means for the focus handoff (#175 step 4): it starts
 * a request for editing, and input is held while one is in flight. Focus alone does neither.
 */
import { bufferInsertFromBeforeInput, bufferInsertFromKeyboard, type BufferedInsert } from './handoff';

export type HandoffInputActions = {
  /** A request for editing is in flight. */
  pending: () => boolean;
  /** Whether this field is read-only for a reason that a takeover can change. */
  mayStart: () => boolean;
  /** Starts a request, with the input that caused it. */
  start: (held?: BufferedInsert[]) => void;
  hold: (insert: BufferedInsert) => void;
  /** A click during a request: the held input goes there. */
  noteSelection: () => void;
};

/** Returns a function that stops listening. */
export function listenForHandoffInput(field: HTMLTextAreaElement, actions: HandoffInputActions): () => void {
  const holdOrStart = (event: Event, insert: BufferedInsert): void => {
    if (actions.pending()) {
      event.preventDefault();
      actions.hold(insert);
      return;
    }
    if (!actions.mayStart()) return;
    event.preventDefault();
    actions.start([insert]);
  };

  const onPointerDown = (): void => {
    if (actions.mayStart()) actions.start();
  };

  const onClick = (): void => {
    if (actions.pending()) actions.noteSelection();
  };

  // Keyboard path: first key in a focused read-only field starts handoff (not plain focus).
  const onKeyDown = (event: KeyboardEvent): void => {
    // Tab must move focus out of a read-only editor — never start handoff or buffer it.
    if (event.key === 'Tab') return;
    const insert = bufferInsertFromKeyboard(event);
    if (insert) holdOrStart(event, insert);
  };

  const onBeforeInput = (event: InputEvent): void => {
    const insert = bufferInsertFromBeforeInput(event);
    if (insert) holdOrStart(event, insert);
    // Input that can't be held must not reach the field during a request either.
    else if (actions.pending()) event.preventDefault();
  };

  const onPaste = (event: ClipboardEvent): void => {
    const text = event.clipboardData?.getData('text/plain');
    if (text) holdOrStart(event, { kind: 'paste', text });
  };

  field.addEventListener('pointerdown', onPointerDown);
  field.addEventListener('click', onClick);
  field.addEventListener('keydown', onKeyDown);
  field.addEventListener('beforeinput', onBeforeInput);
  field.addEventListener('paste', onPaste);
  return () => {
    field.removeEventListener('pointerdown', onPointerDown);
    field.removeEventListener('click', onClick);
    field.removeEventListener('keydown', onKeyDown);
    field.removeEventListener('beforeinput', onBeforeInput);
    field.removeEventListener('paste', onPaste);
  };
}
