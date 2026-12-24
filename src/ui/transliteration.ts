import { TRANSLITERATION_SHORTCUT_KEY as SHORTCUT_KEY, isApplePlatform, isTransliterationShortcut, parseTransliterationShortcut, transliterationShortcutLabel, type TransliterationShortcut } from '../editor/keyboard-shortcuts';
import type { Editor } from '../editor/editor';
import { notifyPrefsChanged, onPrefsChanged } from '../view/prefs-sync';
import { setupShortcutSetting } from './shortcut-setting';

/**
 * Transliteration on/off: the saved mode, the shortcut picker and its key handler, and the
 * toggle's change handler. Every text field that takes document language `follow`s the mode:
 * it transliterates, and the shortcut works in it (#89, #102, #632). The default is
 * ⌘E on Apple devices and Ctrl+Shift+Space elsewhere (#105).
 */
export function setupTransliteration(enabled: HTMLInputElement, editor: Editor, deps: {
  preferenceSaved: (name: string, saved: boolean) => void;
  /** #175 step 7: skip echoing the writer's own prefs event. */
  prefsOrigin?: string;
}): {
  reset: () => boolean;
  applyFromStorage: () => void;
  /** Makes a field follow the mode and its shortcut; the result stops it (for a closed dialog). */
  follow: (target: Editor) => () => void;
  /** The document's editor and every field that follows it. */
  editors: () => Editor[];
  /** Switches the mode when the key is the chosen shortcut (once while held), and says whether it was. */
  toggleOnShortcut: (event: KeyboardEvent) => boolean;
} {
  const { preferenceSaved, prefsOrigin = 'editor' } = deps;
  const following = new Set<Editor>();
  function syncEditorModes(): void {
    for (const target of following) target.setEnabled(enabled.checked);
  }
  function follow(target: Editor): () => void {
    following.add(target);
    target.setEnabled(enabled.checked);
    // On the field itself: a dialog keeps its key events from reaching the document.
    target.field.addEventListener('keydown', onShortcut);
    return () => {
      following.delete(target);
      target.field.removeEventListener('keydown', onShortcut);
    };
  }
  // Plain-text writing is a first-class mode. Remember the choice per browser.
  const TRANSLITERATION_KEY = 'typebridge.transliteration.enabled.v1';
  try { enabled.checked = localStorage.getItem(TRANSLITERATION_KEY) !== 'off'; }
  catch { /* Storage may be unavailable; keep the default enabled mode. */ }
  follow(editor);
  const shortcutLabel = document.querySelector<HTMLElement>('#shortcut-label');
  const modeAnnouncement = document.querySelector<HTMLElement>('#mode-announcement');
  const apple = isApplePlatform();
  let shortcut: TransliterationShortcut = 'default';
  let applyingRemote = false;
  function readShortcut(): void {
    try { shortcut = parseTransliterationShortcut(localStorage.getItem(SHORTCUT_KEY), apple) ?? shortcut; }
    catch { /* Keep the current shortcut when preferences are unavailable. */ }
  }
  readShortcut();
  const shortcutSetting = setupShortcutSetting(value => {
    const saved = saveShortcut(value);
    preferenceSaved('shortcut', saved);
    return saved;
  });
  function renderShortcut(): void {
    const label = transliterationShortcutLabel(shortcut, apple);
    shortcutSetting.show(shortcut);
    if (shortcutLabel) shortcutLabel.textContent = `(${label})`;
    enabled.title = label;
  }
  renderShortcut();
  /** The chosen keys work at once, also when they cannot be saved. */
  function saveShortcut(value: TransliterationShortcut): boolean {
    shortcut = value;
    renderShortcut();
    try {
      localStorage.setItem(SHORTCUT_KEY, value);
      notifyPrefsChanged({ name: 'shortcut', origin: prefsOrigin });
      return true;
    } catch { return false; }
  }
  function toggleOnShortcut(event: KeyboardEvent): boolean {
    if (!isTransliterationShortcut(event, shortcut, apple)) return false;
    // A held key switches once, but its repeats must not reach the browser's own shortcut.
    if (event.repeat) return true;
    enabled.checked = !enabled.checked;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  function onShortcut(event: KeyboardEvent): void {
    if (toggleOnShortcut(event)) event.preventDefault();
  }
  // The words beside the switch choose a side rather than toggling: "Latin" turns
  // transliteration off and "Кириллица" turns it on (#123, step 5).
  function choose(on: boolean): void {
    if (enabled.checked === on) return;
    enabled.checked = on;
    enabled.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const [latinSide, cyrillicSide] = document.querySelectorAll<HTMLElement>('.mode-switch .mode-side');
  latinSide?.addEventListener('click', () => { choose(false); enabled.focus(); });
  cyrillicSide?.addEventListener('click', event => { event.preventDefault(); choose(true); enabled.focus(); });
  let modeSaved = true;
  enabled.addEventListener('change', () => {
    syncEditorModes();
    // Announce only where the change was made; other windows and tabs follow silently,
    // so a screen reader does not hear it once per window (#175 follow-up).
    if (applyingRemote) return;
    if (modeAnnouncement) {
      modeAnnouncement.textContent = enabled.checked ? 'Transliteration on' : 'Transliteration off';
    }
    // Editing continues even when browser storage is blocked.
    try {
      localStorage.setItem(TRANSLITERATION_KEY, enabled.checked ? 'on' : 'off');
      modeSaved = true;
      preferenceSaved('transliteration', true);
      notifyPrefsChanged({ name: 'transliteration', origin: prefsOrigin });
    } catch {
      modeSaved = false;
      preferenceSaved('transliteration', false);
    }
  });

  function applyFromStorage(): void {
    applyingRemote = true;
    try {
      try { enabled.checked = localStorage.getItem(TRANSLITERATION_KEY) !== 'off'; }
      catch { /* Keep the current mode when storage is blocked. */ }
      // Dispatch so listeners outside this module sync too.
      // applyingRemote keeps the change handler from rewriting storage or re-notifying.
      enabled.dispatchEvent(new Event('change', { bubbles: true }));
      readShortcut();
      renderShortcut();
    } finally {
      applyingRemote = false;
    }
  }

  onPrefsChanged(detail => {
    if (detail.name === 'transliteration' || detail.name === 'shortcut' || detail.name === 'reset') {
      applyFromStorage();
    }
  }, { skipOrigin: prefsOrigin });

  return {
    applyFromStorage,
    follow,
    editors: () => [...following],
    toggleOnShortcut,
    reset: () => {
      enabled.checked = true;
      enabled.dispatchEvent(new Event('change', { bubbles: true }));
      const shortcutSaved = saveShortcut('default');
      return modeSaved && shortcutSaved;
    },
  };
}
