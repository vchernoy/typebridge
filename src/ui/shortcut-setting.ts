import {
  isApplePlatform, parseTransliterationShortcut, recordTransliterationShortcut, transliterationOptionLabel,
  transliterationShortcutLabel, type TransliterationShortcut,
} from '../editor/keyboard-shortcuts';

/**
 * Settings → Transliteration shortcut, on the host page and in the single editor: the list of
 * ready-made choices, **Record keys…** for the person's own (#69, #105) and Reset. The owner
 * saves the choice, says whether that worked, and calls `show` with the one in effect.
 */
export function setupShortcutSetting(save: (value: TransliterationShortcut) => boolean): { show: (value: TransliterationShortcut) => void } {
  const apple = isApplePlatform();
  const select = document.querySelector<HTMLSelectElement>('#translit-shortcut');
  const record = document.querySelector<HTMLButtonElement>('#shortcut-record');
  const status = document.querySelector<HTMLElement>('#shortcut-status');
  const say = (text: string): void => { if (status) status.textContent = text; };
  for (const option of select?.options ?? []) {
    const value = parseTransliterationShortcut(option.value, apple);
    if (value) option.textContent = transliterationOptionLabel(value, apple);
  }
  let recording = false;
  /** A key was just recorded and may still be down: neither its repeats nor its release may act. */
  let releasing = false;
  function choose(value: TransliterationShortcut): void {
    say(save(value) ? `Shortcut saved: ${transliterationShortcutLabel(value, apple)}` : 'Shortcut could not be saved');
  }
  function show(value: TransliterationShortcut): void {
    if (!recording) say('');
    if (!select) return;
    if (value.startsWith('custom:')) {
      let own = select.querySelector<HTMLOptionElement>('option[value^="custom:"]');
      if (!own) {
        own = document.createElement('option');
        select.querySelector('option[value="off"]')!.before(own);
      }
      own.value = value;
      own.textContent = transliterationOptionLabel(value, apple);
    }
    select.value = value;
  }
  select?.addEventListener('change', () => {
    const value = parseTransliterationShortcut(select.value, apple);
    if (value) choose(value);
  });
  document.querySelector<HTMLButtonElement>('#shortcut-reset')?.addEventListener('click', () => { choose('default'); });

  function setRecording(on: boolean): void {
    if (!record || recording === on) return;
    recording = on;
    record.textContent = on ? 'Press the keys…' : 'Record keys…';
    record.setAttribute('aria-pressed', String(on));
  }
  record?.addEventListener('click', event => {
    if (recording) { setRecording(false); say('Recording cancelled'); return; }
    // Safari does not focus a clicked button, and the key presses must arrive here.
    (event.currentTarget as HTMLButtonElement).focus();
    setRecording(true);
    say('Press the keys you want. Escape cancels. If nothing happens, the system or another app is using those keys.');
  });
  record?.addEventListener('blur', () => { if (recording) { setRecording(false); say('Recording stopped. If the keys you pressed opened something else, the system or another app is using them.'); } });
  // Safari would take the focus off the button first, and the click would then start recording again.
  record?.addEventListener('mousedown', event => { if (recording) event.preventDefault(); });
  record?.addEventListener('keydown', event => {
    if (!recording) {
      if (releasing && event.repeat) { event.preventDefault(); event.stopPropagation(); }
      else releasing = false;
      return;
    }
    if (event.key === 'Tab') return; // Leaves the button, which stops recording.
    // Nothing pressed here may also run its usual action or close Settings.
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { setRecording(false); say('Recording cancelled'); return; }
    const result = recordTransliterationShortcut(event, apple);
    if (!result) return;
    if ('refused' in result) { say(`${result.refused}. Press other keys, or Escape to cancel.`); return; }
    setRecording(false);
    releasing = true;
    choose(result.shortcut);
  });
  // Space and Enter press a button on key up; while recording that press belongs to the shortcut.
  record?.addEventListener('keyup', event => {
    if (recording || releasing) event.preventDefault();
    // Modifiers may be let go first. (macOS reports no release for a letter while ⌘ is down.)
    if (!['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) releasing = false;
  });
  return { show };
}
