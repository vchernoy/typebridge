/** Small DOM helpers for the account dialogs (#435). */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
}

export function button(id: string, label: string, onClick: () => void): HTMLButtonElement {
  const element = el('button', { id, type: 'button', textContent: label });
  element.addEventListener('click', onClick);
  return element;
}

/** Enter in a dialog field chooses the dialog's confirm action. */
export function submitOnEnter(input: HTMLInputElement): void {
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const confirm = input.closest('.confirm-dialog')?.querySelector<HTMLButtonElement>('.confirm-dialog-actions button:last-child');
    if (!confirm) return;
    event.preventDefault();
    confirm.click();
  });
}

export function field(id: string, label: string, type: 'text' | 'password', hint?: string): { input: HTMLInputElement; nodes: Node[] } {
  const input = el('input', { id, type, autocomplete: type === 'password' ? 'current-password' : 'off', spellcheck: false });
  submitOnEnter(input);
  const nodes: Node[] = [el('label', { htmlFor: id, textContent: label }), input];
  if (hint) {
    const note = el('p', { id: `${id}-hint`, className: 'setting-note', textContent: hint });
    input.setAttribute('aria-describedby', note.id);
    nodes.push(note);
  }
  return { input, nodes };
}

export function errorLine(text: string): HTMLElement {
  const line = el('p', { className: 'account-error', textContent: text });
  line.setAttribute('role', 'alert');
  line.hidden = text === '';
  return line;
}
