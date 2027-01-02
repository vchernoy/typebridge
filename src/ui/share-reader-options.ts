/** Share → Reader options: rendered page or source, title shown or not, and whether readers can edit a copy. */
import type { ReaderChoices, ShareContent } from './share-content';

export type ShareReaderOptions = {
  element: HTMLElement;
  chosen: () => ReaderChoices;
  /** Takes the view from its control, and says all choices beside Reader options. */
  apply: () => void;
  /** Calls the handler of a control whenever the person changes it. */
  onChange: (handlers: { edit: () => void; heading: () => void; view: () => void }) => void;
};

export function readerOptionsSummary({ view, heading, edit }: ReaderChoices): string {
  return `${view === 'rendered' ? 'Rendered page' : 'Source'} · ${heading ? 'Title shown' : 'Title hidden'} · ${edit ? 'Edit a copy shown' : 'Edit a copy hidden'}`;
}

function checkboxOption(id: string, text: string, checked: boolean): { label: HTMLLabelElement; input: HTMLInputElement } {
  const label = document.createElement('label');
  label.className = 'share-option';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = id;
  input.checked = checked;
  label.append(input, text);
  return { label, input };
}

/** `editLocked`: the document came with Edit hidden for its readers, and they can't offer it to others. */
export function createShareReaderOptions({ format, initial }: Pick<ShareContent, 'format' | 'initial'>, editLocked: boolean): ShareReaderOptions {
  const { label: editLabel, input: edit } = checkboxOption('share-edit', ' Readers can edit a copy', initial.edit);
  edit.disabled = editLocked;
  const { label: headingLabel, input: heading } = checkboxOption('share-heading', ' Show title on the page', initial.heading);

  const viewLabel = document.createElement('label');
  viewLabel.className = 'share-option';
  viewLabel.textContent = 'Readers see: ';
  const viewSelect = document.createElement('select');
  viewSelect.id = 'share-view';
  for (const [value, text] of [['rendered', 'Rendered page'], ['source', 'Source']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    viewSelect.append(option);
  }
  viewSelect.value = initial.view;
  viewLabel.append(viewSelect);

  const element = document.createElement('details');
  element.className = 'share-reader-options';
  const summary = document.createElement('summary');
  summary.id = 'share-options-toggle';
  const values = document.createElement('span');
  values.className = 'share-option-values';
  summary.append('Reader options', values);
  element.append(summary, editLabel, headingLabel);
  if (format === 'markdown') element.append(viewLabel);

  // The view the document came with stays until something changes, also for a format with no such choice.
  let view = initial.view;
  const describe = (): void => { values.textContent = readerOptionsSummary({ view, heading: heading.checked, edit: edit.checked }); };
  describe();

  return {
    element,
    chosen: () => ({ view, heading: heading.checked, edit: editLocked ? initial.edit : edit.checked }),
    apply: () => {
      view = format === 'markdown' && viewSelect.value === 'rendered' ? 'rendered' : 'source';
      describe();
    },
    onChange: (handlers) => {
      edit.addEventListener('change', handlers.edit);
      heading.addEventListener('change', handlers.heading);
      viewSelect.addEventListener('change', handlers.view);
    },
  };
}
