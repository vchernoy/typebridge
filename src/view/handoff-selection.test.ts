import { expect, it } from 'vitest';
import { createHandoffSelection } from './handoff-selection';

function setup(selectionStart: number | null = 7, selectionEnd: number | null = 14) {
  const field = { value: 'Shared handoff text', selectionStart, selectionEnd, readOnly: true };
  return { field, selection: createHandoffSelection(field as HTMLTextAreaElement) };
}

it('keeps both ends and the text they were measured against', () => {
  const { field, selection } = setup();
  selection.note();
  field.value = 'PREFIX Shared handoff text';
  expect(selection.current()).toEqual({ start: 7, end: 14, fromText: 'Shared handoff text' });
});

it('keeps a caret at the start, and falls back to the end without a selection', () => {
  const atStart = setup(0, 0);
  atStart.selection.note();
  expect(atStart.selection.current()).toMatchObject({ start: 0, end: 0 });

  const none = setup(null, null);
  none.selection.note();
  expect(none.selection.current()).toMatchObject({ start: 19, end: 19 });

  const noEnd = setup(4, null);
  noEnd.selection.note();
  expect(noEnd.selection.current()).toMatchObject({ start: 4, end: 4 });
});

it('takes the newer selection with its text before the takeover', () => {
  const { field, selection } = setup();
  selection.note();
  Object.assign(field, { value: 'Newer text', selectionStart: 2, selectionEnd: 5 });
  selection.refresh();
  expect(selection.current()).toEqual({ start: 2, end: 5, fromText: 'Newer text' });
});

it('does not let the browser wipe a selection in the read-only field', () => {
  const { field, selection } = setup();
  selection.note();
  Object.assign(field, { selectionStart: 0, selectionEnd: 0 });
  selection.refresh();
  expect(selection.current()).toMatchObject({ start: 7, end: 14 });

  // Not a wipe once the field is editable or empty.
  field.readOnly = false;
  selection.refresh();
  expect(selection.current()).toMatchObject({ start: 0, end: 0 });

  const emptied = setup();
  emptied.selection.note();
  Object.assign(emptied.field, { value: '', selectionStart: 0, selectionEnd: 0 });
  emptied.selection.refresh();
  expect(emptied.selection.current()).toEqual({ start: 0, end: 0, fromText: '' });
});

it('follows the text when the caret was at the start anyway', () => {
  const { field, selection } = setup(0, 0);
  selection.note();
  field.value = 'Newer text';
  selection.refresh();
  expect(selection.current()).toEqual({ start: 0, end: 0, fromText: 'Newer text' });
});

it('keeps what it has when the field reports no selection', () => {
  const { field, selection } = setup();
  selection.note();
  Object.assign(field, { selectionStart: null, selectionEnd: null });
  selection.refresh();
  expect(selection.current()).toMatchObject({ start: 7, end: 14 });
});

it('lets go of the text once the request is over', () => {
  const { selection } = setup();
  selection.note();
  selection.forget();
  expect(selection.current().fromText).toBe('');
});
