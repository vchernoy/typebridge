import { russianPack } from '../core/russian';
import { effectivePack, exportRules, importRules, loadOverrides, saveOverrides, validateOverrides, type Overrides } from '../core/custom-rules';
import { createTransliterator } from '../core/transliterate';
import type { Editor } from '../editor/editor';
import { notifyPrefsChanged, onPrefsChanged } from '../view/prefs-sync';

/**
 * Transliteration rules panel: edit, save, reset, export and import custom mappings, and
 * push the effective rules to every transliterating field. `targets` is read when rules
 * change, so fields created after setup (the draft title) still receive them.
 */
export function setupRules(
  targets: () => Editor[],
  options?: { prefsOrigin?: string },
): () => boolean {
  const prefsOrigin = options?.prefsOrigin ?? 'editor';
  function applyRules(): void {
    for (const target of targets()) {
      if (target) target.setRules(overrides);
    }
  }
  const rulesText = document.querySelector<HTMLTextAreaElement>('#rules-text');
  const rulesStatus = document.querySelector<HTMLElement>('#rules-status');
  let overrides: Overrides = loadOverrides();
  const tryInput = document.querySelector<HTMLInputElement>('#rules-try');
  const tryResult = document.querySelector<HTMLOutputElement>('#rules-try-result');
  const chartBody = document.querySelector<HTMLTableSectionElement>('#rules-chart-body');
  function renderRules(): void {
    if (rulesText) rulesText.value = effectivePack(overrides).mappings.map(rule => rule.input + ' = ' + rule.output).join('\n');
    renderChart();
    renderTry();
  }
  // Accessible reference (#8): a table of the saved rules, custom ones marked.
  function renderChart(): void {
    if (!chartBody) return;
    const defaults = new Map(russianPack.mappings.map(rule => [rule.input, rule.output]));
    chartBody.replaceChildren(...effectivePack(overrides).mappings.map(rule => {
      const row = document.createElement('tr');
      const type = document.createElement('td');
      type.textContent = rule.input;
      const get = document.createElement('td');
      get.textContent = rule.output;
      if (defaults.get(rule.input) !== rule.output) get.append(' (custom)');
      row.append(type, get);
      return row;
    }));
  }
  // Live preview (#8): the sample converted with the rules as currently edited, saved or not.
  function renderTry(): void {
    if (!tryInput || !tryResult) return;
    if (!tryInput.value) { tryResult.textContent = ''; return; }
    try {
      const edited = rulesText ? validateOverrides(parseRules(rulesText.value)) : overrides;
      tryResult.textContent = createTransliterator(effectivePack(edited))(tryInput.value);
    } catch (error) {
      tryResult.textContent = 'Fix the rules to see a preview: ' + (error instanceof Error ? error.message : 'invalid rules');
    }
  }
  tryInput?.addEventListener('input', renderTry);
  rulesText?.addEventListener('input', renderTry);
  function parseRules(text: string): Overrides {
    const proposed: Overrides = Object.create(null) as Overrides;
    const seen = new Set<string>();
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const match = /^\s*([^=]+?)\s*=\s*([^=]+?)\s*$/.exec(line);
      if (!match) throw new Error('Use Latin = Cyrillic, one rule per line');
      const input = match[1].trim(), output = match[2].trim();
      if (seen.has(input)) throw new Error('Duplicate rule: ' + input);
      seen.add(input);
      proposed[input] = output;
    }
    // Missing default rules retain their built-in mapping; explicit edits override it.
    const defaults = new Map(russianPack.mappings.map(rule => [rule.input, rule.output]));
    const changes: Overrides = Object.create(null) as Overrides;
    for (const [input, output] of Object.entries(proposed)) {
      if (defaults.get(input) !== output) changes[input] = output;
    }
    return changes;
  }
  function reloadFromStorage(announce?: string): void {
    overrides = loadOverrides();
    applyRules();
    renderRules();
    if (announce && rulesStatus) rulesStatus.textContent = announce;
  }
  document.querySelector<HTMLButtonElement>('#rules-save')?.addEventListener('click', () => {
    if (!rulesText) return;
    try {
      const next = parseRules(rulesText.value);
      saveOverrides(next);
      overrides = next;
      applyRules();
      renderRules();
      if (rulesStatus) rulesStatus.textContent = 'Rules saved locally';
      notifyPrefsChanged({ name: 'rules', origin: prefsOrigin });
    } catch (error) {
      if (rulesStatus) rulesStatus.textContent = error instanceof Error ? error.message : 'Invalid rules';
    }
  });
  function resetRules(): boolean {
    try {
      saveOverrides({});
      overrides = {};
      applyRules();
      renderRules();
      if (rulesStatus) rulesStatus.textContent = 'Default rules restored';
      notifyPrefsChanged({ name: 'rules', origin: prefsOrigin });
      return true;
    } catch {
      if (rulesStatus) rulesStatus.textContent = 'Unable to save rules';
      return false;
    }
  }
  document.querySelector<HTMLButtonElement>('#rules-reset')?.addEventListener('click', resetRules);
  document.querySelector<HTMLButtonElement>('#rules-export')?.addEventListener('click', () => {
    const blob = new Blob([exportRules(overrides)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'typebridge-rules.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  document.querySelector<HTMLInputElement>('#rules-import')?.addEventListener('change', async event => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      if (file.size > 65536) throw new Error('Rules file is too large');
      const next = importRules(await file.text());
      saveOverrides(next); overrides = next; applyRules(); renderRules();
      if (rulesStatus) rulesStatus.textContent = 'Rules imported';
      notifyPrefsChanged({ name: 'rules', origin: prefsOrigin });
    } catch (error) {
      if (rulesStatus) rulesStatus.textContent = error instanceof Error ? error.message : 'Import failed';
    } finally { input.value = ''; }
  });
  renderRules();
  onPrefsChanged(detail => {
    if (detail.name === 'rules' || detail.name === 'reset') reloadFromStorage();
  }, { skipOrigin: prefsOrigin });
  return resetRules;
}
