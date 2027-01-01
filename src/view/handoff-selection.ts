/**
 * Where the input held during a takeover will go (#175 step 4): the selection in the read-only
 * field and the text its offsets were measured against, which the owner's text may differ from.
 */

/**
 * Carry both selection endpoints so the first buffered insert/delete can replace
 * a pre-handoff range. A collapsed 0–0 caret is preserved (Home / click at start);
 * do not rewrite it to the end — that stole intentional start carets.
 */
function readHandoffSelection(field: HTMLTextAreaElement): { start: number; end: number } {
  const start = field.selectionStart;
  const end = field.selectionEnd;
  if (typeof start !== 'number') {
    const len = field.value.length;
    return { start: len, end: len };
  }
  const endVal = typeof end === 'number' ? end : start;
  return { start, end: endVal };
}

export type HandoffSelection = {
  /** Takes the field's selection: when a request starts, and when a click moves the caret during it. */
  note: () => void;
  /** Takes it again just before the takeover, unless the browser wiped it meanwhile. */
  refresh: () => void;
  current: () => { start: number; end: number; fromText: string };
  /** The request is over: don't keep the text. */
  forget: () => void;
};

export function createHandoffSelection(field: HTMLTextAreaElement): HandoffSelection {
  let selection = { start: 0, end: 0 };
  /** Text the selection offsets were measured against (reader view before install). */
  let fromText = '';

  const note = (): void => {
    selection = readHandoffSelection(field);
    fromText = field.value;
  };

  return {
    note,
    // Refresh from the live field, but don't let a transient read-only 0–0 wipe a
    // real selection captured when the request started (or updated on click).
    refresh: () => {
      const liveStart = field.selectionStart;
      const liveEnd = field.selectionEnd;
      if (typeof liveStart !== 'number') return;
      const liveEndVal = typeof liveEnd === 'number' ? liveEnd : liveStart;
      const wipedToEmpty = field.readOnly
        && liveStart === 0
        && liveEndVal === 0
        && field.value.length > 0
        && (selection.start !== selection.end || selection.start !== 0);
      if (!wipedToEmpty) note();
    },
    current: () => ({ ...selection, fromText }),
    forget: () => { fromText = ''; },
  };
}
