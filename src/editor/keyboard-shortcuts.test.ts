import { describe, expect, it } from 'vitest';
import { SHORTCUTS, formatShortcut, isApplePlatform, isTransliterationShortcut, transliterationOptionLabel, transliterationShortcutLabel } from './keyboard-shortcuts';

describe('effective shortcut labels', () => {
  it('keeps Control as the typing default on Apple while primary commands use Command', () => {
    expect(transliterationShortcutLabel('default', true)).toBe('⌃⇧Space');
    expect(formatShortcut(SHORTCUTS.find, true)).toBe('⌘F');
    expect(formatShortcut(SHORTCUTS.focus, false)).toBe('Ctrl+Shift+Enter');
  });
  it('reflects saved F-key options and disabled shortcuts without changing them', () => {
    expect(transliterationShortcutLabel('f8', true)).toBe('⇧⌘F8');
    expect(transliterationShortcutLabel('f8', false)).toBe('Ctrl+Shift+F8');
    expect(transliterationShortcutLabel('off', true)).toBe('Shortcut disabled');
  });
});

describe('the typing-mode shortcut', () => {
  const press = (code: string, keys: Partial<KeyboardEvent> = {}) =>
    ({ code, keyCode: 0, isComposing: false, repeat: false, shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, ...keys });
  const ctrl = { ctrlKey: true };
  const command = { metaKey: true };
  it('is only the chosen key', () => {
    expect(isTransliterationShortcut(press('Space', ctrl), 'default', false)).toBe(true);
    expect(isTransliterationShortcut(press('F7', ctrl), 'default', false)).toBe(false);
    expect(isTransliterationShortcut(press('F7', ctrl), 'f7', false)).toBe(true);
    expect(isTransliterationShortcut(press('Space', ctrl), 'f7', false)).toBe(false);
    for (const code of ['Space', 'F7', 'F8', 'F9']) expect(isTransliterationShortcut(press(code, ctrl), 'off', false)).toBe(false);
  });
  it('uses Control for Space everywhere and Command for F-keys on Apple', () => {
    expect(isTransliterationShortcut(press('Space', ctrl), 'default', true)).toBe(true);
    expect(isTransliterationShortcut(press('Space', command), 'default', true)).toBe(false);
    expect(isTransliterationShortcut(press('F8', command), 'f8', true)).toBe(true);
    expect(isTransliterationShortcut(press('F8', ctrl), 'f8', true)).toBe(false);
  });
  it('ignores other modifiers, repeats and IME keys', () => {
    for (const keys of [{ shiftKey: false }, { altKey: true }, { metaKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
      expect(isTransliterationShortcut(press('Space', { ...ctrl, ...keys }), 'default', false)).toBe(false);
    }
  });
});

describe('platform style', () => {
  it('writes Apple shortcuts as symbols in Apple order with no separators', () => {
    expect(formatShortcut(SHORTCUTS.redo, true)).toBe('⇧⌘Z');
    expect(formatShortcut(SHORTCUTS.convertCyrillic, true)).toBe('⇧⌘L');
    expect(formatShortcut(SHORTCUTS.focus, true)).toBe('⇧⌘Return');
    expect(formatShortcut(SHORTCUTS.escape, true)).toBe('Esc');
    expect(formatShortcut(SHORTCUTS.outdent, true)).toBe('⇧Tab');
  });
  it('writes Windows and Linux shortcuts as words joined by + with no spaces', () => {
    expect(transliterationShortcutLabel('default', false)).toBe('Ctrl+Shift+Space');
    expect(formatShortcut(SHORTCUTS.redo, false)).toBe('Ctrl+Shift+Z');
    expect(formatShortcut(SHORTCUTS.find, false)).toBe('Ctrl+F');
    expect(formatShortcut(SHORTCUTS.escape, false)).toBe('Escape');
    expect(formatShortcut(SHORTCUTS.outdent, false)).toBe('Shift+Tab');
  });
  it('labels the Settings picker for each platform', () => {
    expect(transliterationOptionLabel('default', true)).toBe('Default (⌃⇧Space)');
    expect(transliterationOptionLabel('default', false)).toBe('Default (Ctrl+Shift+Space)');
    expect(transliterationOptionLabel('f7', true)).toBe('⇧⌘F7');
    expect(transliterationOptionLabel('f7', false)).toBe('Ctrl+Shift+F7');
    expect(transliterationOptionLabel('off', true)).toBe('Disabled');
  });
  it('treats Mac, iPhone and iPad as Apple', () => {
    for (const platform of ['MacIntel', 'iPhone', 'iPad']) expect(isApplePlatform(platform)).toBe(true);
    for (const platform of ['Win32', 'Linux x86_64', 'Linux armv8l']) expect(isApplePlatform(platform)).toBe(false);
  });
});
