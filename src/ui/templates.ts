/**
 * Documents → From template or example… (#390 step 3, #568): bundled starter documents and the
 * worked examples of docs/examples. Choosing one creates a normal new document with that text,
 * like Import. The examples' text is a separate part of the app, loaded when one is chosen.
 */
import priceQuote from '../templates/price-quote.md?raw';
import lesson from '../templates/lesson.md?raw';
import selfCheck from '../templates/self-check.md?raw';
import type { DocumentFormat } from '../editor/document-fields';

export type DocumentTemplate = {
  id: string;
  /** Name in the chooser and title of the new document. */
  title: string;
  description: string;
  text: string | (() => Promise<string>);
  format: DocumentFormat;
};

export const DOCUMENT_TEMPLATES: readonly DocumentTemplate[] = [
  { id: 'price-quote', title: 'Price quote', description: 'A form: quantity, price, discount and tax, with live totals.', text: priceQuote, format: 'markdown' },
  { id: 'lesson', title: 'Lesson with a formula', description: 'A formula that fills in as the reader moves a slider.', text: lesson, format: 'markdown' },
  { id: 'self-check', title: 'Quick self-check', description: 'A question with instant feedback for each answer.', text: selfCheck, format: 'markdown' },
];

type ExampleName = keyof typeof import('./example-texts').EXAMPLE_TEXTS;
const exampleText = (name: ExampleName) => async (): Promise<string> => (await import('./example-texts')).EXAMPLE_TEXTS[name];

/** The documents of docs/examples, titled by their first heading. */
export const DOCUMENT_EXAMPLES: readonly DocumentTemplate[] = [
  { id: 'phone-plans', title: 'Which phone plan is cheaper?', description: 'A slider and editable prices compare two monthly bills.', text: exampleText('phone-plans'), format: 'markdown' },
  { id: 'trip-budget', title: 'Trip budget', description: 'Travel and lodging choices with a total, a cost per person and a pie chart.', text: exampleText('trip-budget'), format: 'markdown' },
  { id: 'delivery-choices', title: 'Delivery calculator', description: 'Radio buttons, a menu and a number field that set one delivery cost.', text: exampleText('delivery-choices'), format: 'markdown' },
  { id: 'quick-quiz', title: 'Quick quiz', description: 'Number and choice questions with Check, Retake and a score.', text: exampleText('quick-quiz'), format: 'markdown' },
];

/**
 * Show the template chooser. Resolves with the chosen template, or undefined when closed
 * (Cancel or Escape). Focus returns to `returnFocus` either way.
 */
export function chooseTemplate(returnFocus: HTMLElement | null): Promise<DocumentTemplate | undefined> {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.id = 'template-dialog';
    dialog.className = 'template-dialog';
    dialog.setAttribute('aria-labelledby', 'template-title');
    const title = document.createElement('h2');
    title.id = 'template-title';
    title.textContent = 'New from template or example';
    let chosen: DocumentTemplate | undefined;
    const choices = (id: string, label: string, templates: readonly DocumentTemplate[]): [HTMLElement, HTMLElement] => {
      const heading = document.createElement('h3');
      heading.id = id;
      heading.textContent = label;
      const list = document.createElement('ul');
      list.className = 'template-list';
      list.setAttribute('aria-labelledby', id);
      for (const template of templates) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.id = `template-${template.id}`;
        button.className = 'template-choice';
        const name = document.createElement('strong');
        name.textContent = template.title;
        const description = document.createElement('span');
        description.textContent = template.description;
        button.append(name, description);
        button.addEventListener('click', () => { chosen = template; dialog.close(); });
        item.append(button);
        list.append(item);
      }
      return [heading, list];
    };
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.id = 'template-cancel';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => dialog.close());
    const actions = document.createElement('div');
    actions.className = 'template-actions';
    actions.append(cancel);
    dialog.append(
      title,
      ...choices('template-starters-title', 'Templates to fill in', DOCUMENT_TEMPLATES),
      ...choices('template-examples-title', 'Examples: create your own copy', DOCUMENT_EXAMPLES),
      actions,
    );
    // Keep keys inside the modal: page handlers (Focus mode, Find and menu Escape layers) listen
    // on document and would otherwise take Escape and preventDefault the native dismissal.
    // Not calling preventDefault here keeps the browser's own Escape → cancel → close.
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(chosen);
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>('.template-choice')?.focus();
  });
}
