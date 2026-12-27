/** Mirror the existing page mode inside a modal without moving focus to its inert background. */
export function bindTypingModeControl(enabled: HTMLInputElement, button: HTMLButtonElement, status: HTMLElement): () => void {
  const render = (): void => {
    button.textContent = `Typing: ${enabled.checked ? 'Кириллица' : 'Latin'}`;
  };
  const changed = (): void => {
    render();
    status.textContent = `Typing mode: ${enabled.checked ? 'Кириллица' : 'Latin'}.`;
  };
  const toggle = (): void => {
    enabled.checked = !enabled.checked;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
  };
  render();
  enabled.addEventListener('change', changed);
  button.addEventListener('click', toggle);
  return () => {
    enabled.removeEventListener('change', changed);
    button.removeEventListener('click', toggle);
  };
}
