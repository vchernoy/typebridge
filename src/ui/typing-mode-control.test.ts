import { expect, it } from 'vitest';
import { bindTypingModeControl } from './typing-mode-control';

it('uses the existing mode change path, follows shortcuts/remote changes, and detaches on close', () => {
  const enabled = Object.assign(new EventTarget(), { checked: true }) as HTMLInputElement;
  const button = Object.assign(new EventTarget(), { textContent: '' }) as HTMLButtonElement;
  const status = { textContent: '' } as HTMLElement;
  let changes = 0;
  enabled.addEventListener('change', () => { changes++; });
  const stop = bindTypingModeControl(enabled, button, status);
  expect(button.textContent).toBe('Typing: Кириллица');
  expect(status.textContent).toBe(''); // Opening is not a mode change.
  button.dispatchEvent(new Event('click'));
  expect(enabled.checked).toBe(false);
  expect(changes).toBe(1);
  expect(button.textContent).toBe('Typing: Latin');
  expect(status.textContent).toBe('Typing mode: Latin.');
  enabled.checked = true;
  enabled.dispatchEvent(new Event('change'));
  expect(button.textContent).toBe('Typing: Кириллица');
  expect(status.textContent).toBe('Typing mode: Кириллица.');
  stop();
  enabled.checked = false;
  enabled.dispatchEvent(new Event('change'));
  expect(button.textContent).toBe('Typing: Кириллица');
  button.dispatchEvent(new Event('click'));
  expect(enabled.checked).toBe(false);
});
