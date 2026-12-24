/** Shared effective key metadata. Only the typing-mode shortcut can be changed (#69). */
type Binding = { key: string; primary?: boolean; control?: boolean; command?: boolean; alt?: boolean; shift?: boolean };
export const SHORTCUTS = {
  undo: { key: 'z', primary: true },
  redo: { key: 'z', primary: true, shift: true },
  redoAlternate: { key: 'y', primary: true },
  convertCyrillic: { key: 'l', primary: true, shift: true },
  convertLatin: { key: 'k', primary: true, shift: true },
  find: { key: 'f', primary: true },
  goto: { key: 'g', primary: true },
  focus: { key: 'Enter', primary: true, shift: true },
  indent: { key: 'Tab' },
  outdent: { key: 'Tab', shift: true },
  escape: { key: 'Escape' },
  nextMatch: { key: 'Enter' },
  previousMatch: { key: 'Enter', shift: true },
} as const satisfies Record<string, Binding>;
/** The ready-made choices; keys the person recorded are saved as `custom:Meta+Shift+KeyJ`. */
export const TRANSLITERATION_SHORTCUTS = ['default', 'f7', 'f8', 'f9', 'off'] as const;
export type CustomShortcut = `custom:${string}`;
export type TransliterationShortcut = typeof TRANSLITERATION_SHORTCUTS[number] | CustomShortcut;
/** Where the choice is saved in this browser. */
export const TRANSLITERATION_SHORTCUT_KEY = 'typebridge.transliteration.shortcut.v1';
/** Key names as Apple keyboards and menus show them. */
const APPLE_KEY_NAMES: Record<string, string> = { Enter: 'Return', Escape: 'Esc' };
/**
 * A shortcut as people expect to read it: Apple symbols in Apple's modifier order
 * (⌃ Control, ⌥ Option, ⇧ Shift, ⌘ Command, no separators, e.g. ⌃⇧Space), or words joined by +
 * elsewhere (Ctrl+Shift+Space). VoiceOver reads the Apple symbols as their key names.
 */
export function formatShortcut(binding: Binding, apple: boolean): string {
  const key = binding.key.length === 1 ? binding.key.toUpperCase() : binding.key;
  if (apple) {
    const modifiers = (binding.control ? '⌃' : '') + (binding.alt ? '⌥' : '') + (binding.shift ? '⇧' : '')
      + (binding.command || binding.primary ? '⌘' : '');
    return modifiers + (APPLE_KEY_NAMES[key] ?? key);
  }
  const keys: string[] = [];
  if (binding.control || binding.primary) keys.push('Ctrl');
  if (binding.alt) keys.push('Alt');
  if (binding.shift) keys.push('Shift');
  keys.push(key);
  return keys.join('+');
}

/** The exact keys of a typing-mode shortcut: a physical key code and all four modifiers. */
type Chord = { code: string; control: boolean; alt: boolean; shift: boolean; command: boolean };
type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>;
const SYMBOL_KEYS: Record<string, string> = {
  Space: 'Space', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`',
};
/** What a key is called, for the keys a shortcut may use. */
function keyName(code: string): string | undefined {
  return /^Key([A-Z])$/.exec(code)?.[1] ?? /^Digit(\d)$/.exec(code)?.[1] ?? /^F(?:[1-9]|1[0-2])$/.exec(code)?.[0]
    ?? (Object.hasOwn(SYMBOL_KEYS, code) ? SYMBOL_KEYS[code] : undefined);
}
/**
 * The key pressed, by its Latin letter where the keyboard layout has one (so ⌘E is the E key in
 * every Latin layout) and otherwise by its place, so it also works in a Russian layout.
 */
function pressedCode(event: Pick<KeyPress, 'key' | 'code'>): string {
  if (/^[a-z]$/i.test(event.key)) return 'Key' + event.key.toUpperCase();
  // A Latin layout with another character on this key: not the letter printed on a QWERTY one.
  if (event.code.startsWith('Key') && /^[!-~]$/.test(event.key)) return '';
  return event.code;
}
const chordOf = (event: KeyPress): Chord =>
  ({ code: pressedCode(event), control: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, command: event.metaKey });
const isCustom = (choice: TransliterationShortcut): choice is CustomShortcut => choice.startsWith('custom:');
function parseCustom(value: string): Chord | undefined {
  const match = /^custom:(Ctrl\+)?(Alt\+)?(Shift\+)?(Meta\+)?(\w+)$/.exec(value);
  if (!match || !keyName(match[5]!)) return undefined;
  return { code: match[5]!, control: !!match[1], alt: !!match[2], shift: !!match[3], command: !!match[4] };
}
/** The saved choice, or undefined when nothing usable is saved. */
export function parseTransliterationShortcut(stored: string | null | undefined, apple: boolean): TransliterationShortcut | undefined {
  if (!stored) return undefined;
  if (TRANSLITERATION_SHORTCUTS.some(value => value === stored)) return stored as TransliterationShortcut;
  const custom = parseCustom(stored);
  return custom && !refusal(custom, apple) ? stored as CustomShortcut : undefined;
}
function transliterationChord(choice: TransliterationShortcut, apple: boolean): Chord | undefined {
  if (choice === 'off') return undefined;
  if (isCustom(choice)) return parseCustom(choice);
  // ⌘E on Apple (#105): Ctrl+Shift+Space is often taken there by macOS or another app.
  if (choice === 'default') {
    return apple ? { code: 'KeyE', control: false, alt: false, shift: false, command: true }
      : { code: 'Space', control: true, alt: false, shift: true, command: false };
  }
  return { code: choice.toUpperCase(), control: !apple, alt: false, shift: true, command: apple };
}
const formatChord = ({ code, ...modifiers }: Chord, apple: boolean): string =>
  formatShortcut({ ...modifiers, key: keyName(code) ?? code }, apple);

/** Actions that already have keys here, tried with Ctrl or ⌘ alike because their handlers accept both. */
const TAKEN: Array<[code: string, shift: boolean | undefined, action: string]> = [
  ['KeyZ', undefined, 'Undo and Redo'], ['KeyY', undefined, 'Redo'], ['KeyF', false, 'Find'], ['KeyG', false, 'Go to line'],
  ['KeyL', true, 'Convert to Cyrillic'], ['KeyK', true, 'Convert to Latin'],
  ['KeyC', false, 'Copy'], ['KeyX', false, 'Cut'], ['KeyV', undefined, 'Paste'], ['KeyA', false, 'Select all'],
];
/** Why these keys cannot be the typing-mode shortcut, or undefined when they can. */
function refusal(chord: Chord, apple: boolean): string | undefined {
  const { code, control, alt, shift, command } = chord;
  if (!keyName(code)) return 'That key cannot be used. Try a letter, a digit, Space or F7 to F10';
  if (/^F\d/.test(code)) {
    if (['F4', 'F5', 'F6', 'F11', 'F12'].includes(code)) return `${code} is used by the browser or by TypeBridge`;
  } else if (!control && !command) return `Add ${apple ? '⌘ or ⌃' : 'Ctrl'} to the key`;
  if (command && !apple) return 'The Windows key belongs to the system';
  // Ctrl+Alt is AltGr on many Windows keyboards, which types characters.
  if (control && alt && !apple) return 'Ctrl+Alt types characters on some keyboards';
  if (alt) return undefined;
  const taken = TAKEN.find(([key, needsShift]) => key === code && (needsShift === undefined || needsShift === shift));
  if (taken) return `${formatChord(chord, apple)} is already ${taken[2]}`;
  // Tabs and windows: browsers never pass these to a page.
  if ((apple ? command && !control : control) && ['KeyN', 'KeyT', 'KeyW', 'KeyQ'].includes(code)) return `The browser keeps ${formatChord(chord, apple)} for itself`;
  return undefined;
}
/** Keys pressed while recording: nothing yet (only modifiers), a shortcut to save, or why not. */
export function recordTransliterationShortcut(event: KeyPress, apple: boolean): { shortcut: CustomShortcut } | { refused: string } | undefined {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn', 'Dead', 'Process'].includes(event.key) && !keyName(event.code)) return undefined;
  const chord = chordOf(event);
  const refused = refusal(chord, apple);
  if (refused) return { refused };
  return { shortcut: `custom:${chord.control ? 'Ctrl+' : ''}${chord.alt ? 'Alt+' : ''}${chord.shift ? 'Shift+' : ''}${chord.command ? 'Meta+' : ''}${chord.code}` };
}
/** True for a key press of the chosen shortcut; never while composing with an IME or repeating. */
export function isTransliterationShortcut(
  event: KeyPress & Pick<KeyboardEvent, 'keyCode' | 'isComposing' | 'repeat'>,
  choice: TransliterationShortcut, apple: boolean,
): boolean {
  const chord = transliterationChord(choice, apple);
  if (!chord || event.isComposing || event.keyCode === 229 || event.repeat) return false;
  const pressed = chordOf(event);
  return pressed.code === chord.code && pressed.control === chord.control && pressed.alt === chord.alt
    && pressed.shift === chord.shift && pressed.command === chord.command;
}
export function transliterationShortcutLabel(choice: TransliterationShortcut, apple: boolean): string {
  const chord = transliterationChord(choice, apple);
  return chord ? formatChord(chord, apple) : 'Shortcut disabled';
}
/** The Settings picker's text for one choice (the HTML holds a platform-neutral fallback). */
export function transliterationOptionLabel(choice: TransliterationShortcut, apple: boolean): string {
  if (choice === 'off') return 'Disabled';
  const label = transliterationShortcutLabel(choice, apple);
  return choice === 'default' ? `Default (${label})` : isCustom(choice) ? `Your keys (${label})` : label;
}
/** Shortcut labels follow the platform's conventions only on Apple devices. */
export function isApplePlatform(platform: string = navigator.platform): boolean {
  return /Mac|iPhone|iPad/.test(platform);
}
