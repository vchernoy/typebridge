import { describe, expect, it } from 'vitest';
import { SHORTCUTS, formatShortcut, isApplePlatform, isTransliterationShortcut, parseTransliterationShortcut, recordTransliterationShortcut, transliterationOptionLabel, transliterationShortcutLabel } from './keyboard-shortcuts';

describe('effective shortcut labels', () => {
  it('shows the typing default and the primary commands', () => {
    expect(transliterationShortcutLabel('default', true)).toBe('⌘E');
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
    ({ code, key: '', keyCode: 0, isComposing: false, repeat: false, shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, ...keys });
  const ctrl = { ctrlKey: true };
  const command = { metaKey: true };
  it('is only the chosen key', () => {
    expect(isTransliterationShortcut(press('Space', ctrl), 'default', false)).toBe(true);
    expect(isTransliterationShortcut(press('F7', ctrl), 'default', false)).toBe(false);
    expect(isTransliterationShortcut(press('F7', ctrl), 'f7', false)).toBe(true);
    expect(isTransliterationShortcut(press('Space', ctrl), 'f7', false)).toBe(false);
    for (const code of ['Space', 'F7', 'F8', 'F9']) expect(isTransliterationShortcut(press(code, ctrl), 'off', false)).toBe(false);
  });
  it('is Command+E on Apple only, in Latin and Russian layouts alike (#105)', () => {
    const e = { metaKey: true, shiftKey: false };
    expect(isTransliterationShortcut(press('KeyE', { ...e, key: 'e' }), 'default', true)).toBe(true);
    expect(isTransliterationShortcut(press('KeyE', { ...e, key: 'у' }), 'default', true)).toBe(true);
    // Dvorak: the E key is where QWERTY has D, and QWERTY's E key types a period.
    expect(isTransliterationShortcut(press('KeyD', { ...e, key: 'e' }), 'default', true)).toBe(true);
    expect(isTransliterationShortcut(press('KeyE', { ...e, key: '.' }), 'default', true)).toBe(false);
    for (const keys of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: false, ctrlKey: true }]) {
      expect(isTransliterationShortcut(press('KeyE', { ...e, key: 'e', ...keys }), 'default', true)).toBe(false);
    }
    expect(isTransliterationShortcut(press('Space', ctrl), 'default', true)).toBe(false);
    expect(isTransliterationShortcut(press('KeyE', { ...e, key: 'e' }), 'default', false)).toBe(false);
    expect(isTransliterationShortcut(press('KeyE', { ctrlKey: true, shiftKey: false, key: 'e' }), 'default', false)).toBe(false);
  });
  it('uses Command for F-keys on Apple', () => {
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
    expect(transliterationOptionLabel('default', true)).toBe('Default (⌘E)');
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

describe('recorded keys (#69)', () => {
  const none = { shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };
  const record = (code: string, key: string, keys: Partial<typeof none>, apple = true) =>
    recordTransliterationShortcut({ code, key, ...none, ...keys }, apple);
  it('saves the exact keys, labels them and recognises them again', () => {
    const result = record('KeyJ', 'j', { metaKey: true, shiftKey: true });
    expect(result).toEqual({ shortcut: 'custom:Shift+Meta+KeyJ' });
    const saved = parseTransliterationShortcut('custom:Shift+Meta+KeyJ', true)!;
    expect(transliterationShortcutLabel(saved, true)).toBe('⇧⌘J');
    expect(transliterationOptionLabel(saved, true)).toBe('Your keys (⇧⌘J)');
    const down = { ...none, code: 'KeyJ', key: 'о', keyCode: 0, isComposing: false, repeat: false, metaKey: true, shiftKey: true };
    expect(isTransliterationShortcut(down, saved, true)).toBe(true);
    expect(isTransliterationShortcut({ ...down, shiftKey: false }, saved, true)).toBe(false);
    expect(isTransliterationShortcut({ ...down, repeat: true }, saved, true)).toBe(false);
  });
  it('takes Option, symbols, Space and plain F-keys', () => {
    expect(record('KeyE', 'Dead', { metaKey: true, altKey: true })).toEqual({ shortcut: 'custom:Alt+Meta+KeyE' });
    expect(record('Comma', '<', { ctrlKey: true, shiftKey: true })).toEqual({ shortcut: 'custom:Ctrl+Shift+Comma' });
    expect(record('Space', ' ', { ctrlKey: true, shiftKey: true })).toEqual({ shortcut: 'custom:Ctrl+Shift+Space' });
    expect(record('F8', 'F8', {})).toEqual({ shortcut: 'custom:F8' });
    expect(transliterationShortcutLabel('custom:Alt+Meta+KeyE', true)).toBe('⌥⌘E');
    expect(transliterationShortcutLabel('custom:Ctrl+Shift+Comma', false)).toBe('Ctrl+Shift+,');
  });
  it('waits while only modifiers are down', () => {
    expect(record('MetaLeft', 'Meta', { metaKey: true })).toBeUndefined();
    expect(record('ShiftLeft', 'Shift', { shiftKey: true })).toBeUndefined();
  });
  it('refuses keys that type, are taken, or never reach a page, and says why', () => {
    const why = (...args: Parameters<typeof record>) => (record(...args) as { refused: string }).refused;
    expect(why('KeyJ', 'j', {})).toBe('Add ⌘ or ⌃ to the key');
    expect(why('KeyJ', 'J', { shiftKey: true }, false)).toBe('Add Ctrl to the key');
    expect(why('KeyE', 'Dead', { altKey: true })).toBe('Add ⌘ or ⌃ to the key');
    expect(why('KeyF', 'f', { metaKey: true })).toBe('⌘F is already Find');
    expect(why('KeyF', 'f', { ctrlKey: true })).toBe('⌃F is already Find');
    expect(why('KeyZ', 'Z', { metaKey: true, shiftKey: true })).toBe('⇧⌘Z is already Undo and Redo');
    expect(why('KeyL', 'L', { ctrlKey: true, shiftKey: true }, false)).toBe('Ctrl+Shift+L is already Convert to Cyrillic');
    expect(why('KeyC', 'с', { metaKey: true })).toBe('⌘C is already Copy');
    expect(why('KeyT', 't', { metaKey: true })).toBe('The browser keeps ⌘T for itself');
    expect(why('Enter', 'Enter', { metaKey: true })).toContain('That key cannot be used');
    expect(why('F5', 'F5', {})).toContain('F5');
    expect(why('KeyJ', 'j', { metaKey: true }, false)).toContain('Windows key');
    expect(why('KeyJ', 'j', { ctrlKey: true, altKey: true }, false)).toContain('Ctrl+Alt');
  });
  it('ignores a damaged or unusable saved value', () => {
    for (const stored of [null, '', 'f10', 'custom:', 'custom:KeyJ', 'custom:Meta+KeyF', 'custom:Meta+Shift+KeyJ', 'custom:Meta+Enter', 'custom:Meta+constructor', 'custom:<b>']) {
      expect(parseTransliterationShortcut(stored, true)).toBeUndefined();
    }
    expect(parseTransliterationShortcut('f8', true)).toBe('f8');
    expect(parseTransliterationShortcut('off', false)).toBe('off');
  });
});
