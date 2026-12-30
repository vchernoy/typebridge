import { documentFormat, type DocumentFormat } from '../editor/document-fields';
import { inspectInputSnapshot, type InputSnapshot } from '../editor/input-snapshot';
import { olderQuizValuesText, quizStartValues, storedQuizState, type StoredQuizState } from '../editor/quiz-state';
import { DATA_SLOT, exportStandalone, supportsInputs } from '../standalone/document';
import { setupActivePressCopy } from './activepress-copy';
import { askConfirmChoice } from './confirm-dialog';

const STANDALONE_TEMPLATE_URL = '/standalone-template.html';
/** The same file under an address the service worker has not cached, so it is asked from the network. */
const FRESH_TEMPLATE_URL = STANDALONE_TEMPLATE_URL + '?fresh';

/** A response that is not the viewer (a fallback page, say) must not stay in the offline cache. */
async function forgetCachedTemplate(url: string): Promise<void> {
  try {
    for (const name of await caches.keys()) {
      if (name.startsWith('typebridge-')) await (await caches.open(name)).delete(url, { ignoreVary: true });
    }
  } catch { /* No Cache Storage here; nothing was cached. */ }
}

/**
 * The published viewer in place of an older cached one (#598). The older one stays cached until its
 * replacement has arrived, so exporting the author's values keeps working offline. An installed service
 * worker answers a cached address whatever the request's cache mode, hence the second address.
 */
async function refreshTemplate(): Promise<string | undefined> {
  // Left by a page closed halfway: it may be old by now.
  await forgetCachedTemplate(FRESH_TEMPLATE_URL);
  const template = await fetchTemplate(FRESH_TEMPLATE_URL, 'reload');
  if (!template) return;
  try {
    for (const name of await caches.keys()) {
      if (!name.startsWith('typebridge-')) continue;
      const cache = await caches.open(name);
      const fresh = await cache.match(FRESH_TEMPLATE_URL, { ignoreVary: true });
      if (!fresh) continue;
      // Cache.put replaces the matching entry atomically; a failed write must leave the old viewer.
      await cache.put(STANDALONE_TEMPLATE_URL, fresh);
    }
  } catch { /* The next export with current values fetches it again. */ }
  await forgetCachedTemplate(FRESH_TEMPLATE_URL);
  return template;
}

/** The published viewer template, or nothing when it cannot be loaded. */
async function fetchTemplate(url = STANDALONE_TEMPLATE_URL, cache: RequestCache = 'default'): Promise<string | undefined> {
  try {
    const response = await fetch(url, { cache });
    if (!response.ok) return;
    const template = await response.text();
    // Exactly one data slot: anything else is not the viewer, whatever the HTTP status said.
    if (template.split(DATA_SLOT).length === 2) return template;
    await forgetCachedTemplate(url);
  } catch { /* Reported by the caller, like any other response that is not the viewer. */ }
}

/**
 * Export (TXT, TypeBridge JSON) and Import of one document. The file formats and checks are
 * pure functions; `setupExportImport` wires the Documents menu buttons. Saving an import and
 * opening it stay with the caller (`importDocument`), which owns storage and switching.
 */

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const TITLE_MAX = 150;

/** A file-system-safe name from a title: control and reserved characters become '-'. */
export function safeFilename(title: string): string {
  return (title.trim().split('').map(char => char.charCodeAt(0) < 32 || '/\\\\:*?"<>|'.includes(char) ? '-' : char).join('').slice(0, 80) || 'document');
}

/** The TypeBridge JSON export of one document. */
export function exportJson(title: string, text: string, format: DocumentFormat = 'plain'): string {
  const draft = { title, text, format };
  return JSON.stringify({ format: 'typebridge-draft', version: 1, draft }, null, 2);
}

/**
 * Read an import file: `.txt` is the text with the file name as title; `.md` (or `.markdown`) is
 * the same as a Markdown document; `.typebridge.json` (or `.json`) must be a version 1 TypeBridge
 * export. Throws with a user-facing reason otherwise.
 */
export function parseImportFile(name: string, content: string): { title: string; text: string; format?: DocumentFormat } {
  let title = name.replace(/(\.typebridge)?\.(json|txt|md|markdown)$/i, '');
  let text = content;
  let format: DocumentFormat = 'plain';
  if (/\.json$/i.test(name)) {
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object' || !('format' in parsed) || parsed.format !== 'typebridge-draft' || !('version' in parsed) || parsed.version !== 1 || !('draft' in parsed) || !parsed.draft || typeof parsed.draft !== 'object' || !('title' in parsed.draft) || typeof parsed.draft.title !== 'string' || !('text' in parsed.draft) || typeof parsed.draft.text !== 'string') throw new Error('Not a supported TypeBridge document');
    title = parsed.draft.title;
    text = parsed.draft.text;
    if ('format' in parsed.draft && parsed.draft.format !== 'plain' && parsed.draft.format !== 'markdown') throw new Error('Unsupported document format');
    format = documentFormat(parsed.draft as { format?: string });
  } else if (/\.(md|markdown)$/i.test(name)) format = 'markdown';
  else if (!/\.txt$/i.test(name)) throw new Error('Choose a .txt, .md or .typebridge.json file');
  return { title: title.trim().slice(0, TITLE_MAX) || 'Imported document', text, format };
}

function downloadText(filename: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  // Download from the same-origin host when this is one of its editor windows.
  // Firefox/WebKit otherwise check the blob against the parent's frame-src policy.
  // Keep that policy strict: the file is a download, never a new editor-frame document.
  let owner = document;
  if (window.frameElement?.closest('.host-window')) owner = window.parent.document;
  const link = owner.createElement('a');
  link.href = url;
  link.download = filename;
  owner.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Values accepted in Preview for the exact document shown, as Share captures them (#349, #372). */
export type CurrentValues = { inputs?: InputSnapshot; quiz?: StoredQuizState };
/** `previewOpen` tells values not loaded yet from values Preview could not give. */
type CapturedValues = CurrentValues & { previewOpen?: boolean };

/** Block quote markers, list markers and indentation before a line's own text. */
const CONTAINERS = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*/;

/**
 * Does this source declare calc inputs or quiz questions? Decides only whether export asks, so a scan of
 * the lines is enough; what stands inside another code fence is an example, not a declaration.
 */
export function declaresInputs(text: string): boolean {
  let fence: { marker: string; calc: boolean; ended: (line: string) => boolean } | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (fence?.ended(line)) fence = undefined;
    if (fence) {
      const content = line.replace(/^[ \t>]*/, '').trimEnd();
      if (content.startsWith(fence.marker) && content === fence.marker[0]!.repeat(content.length)) fence = undefined;
      else if (fence.calc && /^input[ \t]/.test(content)) return true;
      continue;
    }
    const container = CONTAINERS.exec(line)![0];
    const content = line.slice(container.length);
    const opening = /^(`{3,}(?=[^`]*$)|~{3,})[ \t]*(\S*)/.exec(content);
    if (opening) {
      // An unclosed fence ends with its block quote or list item.
      const ended = container.includes('>') ? (next: string) => !/^[ \t]*>/.test(next)
        : container.trim() ? (next: string) => !!next.trim() && next.search(/\S/) < container.length
        : () => false;
      fence = { marker: opening[1]!, calc: opening[2] === 'calc', ended };
    } else if (/^:{3,}question\b/.test(content)) return true;
  }
  return false;
}

/** What the chosen file holds, in words; nothing when the document has no values to choose. */
export function exportValuesSummary(values: CurrentValues, current: boolean): string {
  const count = values.inputs?.values.length ?? 0;
  const yours = [
    ...(count ? [`${count} current parameter${count === 1 ? '' : 's'}`] : []),
    ...(values.quiz ? ['current quiz answers and results'] : []),
  ].join(' and ');
  if (!yours) return '';
  if (!current) return `The file contains the document’s title and text. It starts with the author’s values${values.quiz ? ' and fresh quizzes' : ''}, without your ${yours}.`;
  return `The file contains the document’s title and text, and your ${yours}.${olderQuizValuesText(quizStartValues(values.quiz, values.inputs?.values ?? []).older)} Anyone with the file can read them. Reset inputs in the file returns to the author’s values.`
    + (values.inputs?.version === 3 ? ' Included parameters share text fields with everyone who has the file.' : '');
}

/** Every value the file holds when the current ones are chosen, one per line, a started quiz's own ones included (#598). */
export function includedValues(values: CurrentValues): string[] {
  const { older, drawn } = quizStartValues(values.quiz, values.inputs?.values ?? []);
  return [
    ...(values.inputs?.values ?? []).map(([name, value]) => `${name} = ${JSON.stringify(value)}`),
    ...older.map(entry => `${entry} (older value, kept by a started quiz)`),
    ...drawn.map(entry => `${entry} (drawn for a started quiz)`),
  ];
}

/**
 * Ask which values the interactive HTML file starts with: the author's (the default) or, on request,
 * the current ones. Nothing to choose means no question. `undefined` when cancelled.
 */
async function chooseExportValues(source: { text: string; format?: DocumentFormat }, captured: CapturedValues, returnFocus: HTMLElement): Promise<CurrentValues | undefined> {
  const checked = captured.inputs && inspectInputSnapshot(captured.inputs);
  const inputs = checked && checked.ok ? checked.snapshot : undefined;
  const values: CurrentValues = inputs ? { inputs, quiz: storedQuizState(captured.quiz) } : {};
  const available = exportValuesSummary(values, true) !== '';
  // Loaded, and nothing in it; or not loaded, and nothing declared.
  if (!available && (inputs || source.format !== 'markdown' || !declaresInputs(source.text))) return {};

  const content = document.createElement('div');
  content.className = 'share-dialog';
  const kind = document.createElement('fieldset');
  kind.className = 'share-kind';
  const legend = document.createElement('legend');
  legend.textContent = 'The file starts with';
  kind.append(legend);
  const summary = document.createElement('p');
  summary.id = 'export-values-summary';
  summary.setAttribute('aria-live', 'polite');
  const choice = (id: string, label: string): HTMLInputElement => {
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'export-values';
    input.id = id;
    const wrapper = document.createElement('label');
    wrapper.className = 'share-kind-option';
    wrapper.append(input, ' ', label);
    kind.append(wrapper);
    return input;
  };
  const author = choice('export-values-author', 'Author’s values');
  const current = choice('export-values-current', 'Current values');
  author.checked = true;
  current.disabled = !available;
  // The names and values themselves stay folded: some are never shown in the document.
  const list = document.createElement('details');
  list.className = 'share-preview-disclosure';
  const listTitle = document.createElement('summary');
  listTitle.textContent = 'Included parameters';
  const listText = document.createElement('div');
  listText.className = 'share-preview';
  const included = includedValues(values);
  listText.textContent = included.join('\n');
  list.append(listTitle, listText);
  const show = (): void => {
    summary.textContent = available ? exportValuesSummary(values, current.checked)
      : 'The file contains the document’s title and text. It starts with the author’s values. Current values are unavailable: '
        + (captured.previewOpen ? 'Preview is still loading or could not read them.' : 'open Preview to load them before exporting.');
    list.hidden = !current.checked || !included.length;
  };
  author.addEventListener('change', show);
  current.addEventListener('change', show);
  show();
  content.append(kind, summary, list);
  const accepted = await askConfirmChoice({ title: 'Export interactive HTML', message: content, confirmLabel: 'Export', cancelLabel: 'Cancel', returnFocus });
  if (!accepted) return;
  return current.checked ? values : {};
}

export type ExportImportDeps = {
  /** Title (or the Untitled default) and text currently shown. */
  exportSurface: () => { title: string; text: string; format?: DocumentFormat };
  /** Current reader values of the same surface; asked for only by the interactive HTML export. */
  currentValues: () => CapturedValues;
  announce: (text: string, options?: { keepConflict?: boolean }) => void;
  isViewMode: () => boolean;
  /** Ask before importing; resolves false to cancel. */
  confirmImport: () => Promise<boolean>;
  /** Save the import as a new document and open it; throws when it cannot be saved. */
  importDocument: (doc: { title: string; text: string; format?: DocumentFormat }) => Promise<{ opened: boolean; conflict: boolean }>;
};

export function setupExportImport(deps: ExportImportDeps): void {
  document.querySelector<HTMLButtonElement>('#export-txt')!.addEventListener('click', () => {
    const { title, text } = deps.exportSurface();
    downloadText(safeFilename(title) + '.txt', text, 'text/plain;charset=utf-8');
    deps.announce('Text exported');
  });
  document.querySelector<HTMLButtonElement>('#export-md')!.addEventListener('click', () => {
    const { title, text } = deps.exportSurface();
    downloadText(safeFilename(title) + '.md', text, 'text/markdown;charset=utf-8');
    deps.announce('Markdown exported');
  });
  document.querySelector<HTMLButtonElement>('#export-json')!.addEventListener('click', () => {
    const { title, text, format } = deps.exportSurface();
    downloadText(safeFilename(title) + '.typebridge.json', exportJson(title, text, format), 'application/json;charset=utf-8');
    deps.announce('Document exported');
  });
  // One self-contained HTML file that works offline (#386): the published viewer template
  // (fetched from this site, cached for offline use after the first export) plus this document.
  // Readers start from the author's values unless the current ones are chosen here.
  const exportHtml = document.querySelector<HTMLButtonElement>('#export-html')!;
  exportHtml.addEventListener('click', async () => {
    // Captured together, before any wait: the file matches what was shown at the click.
    const { title, text, format } = deps.exportSurface();
    const captured = deps.currentValues();
    exportHtml.disabled = true;
    try {
      const values = await chooseExportValues({ text, format }, captured, document.querySelector<HTMLButtonElement>('#doc-menu-open')!);
      if (!values) return;
      let template = await fetchTemplate();
      if (template && values.inputs && !supportsInputs(template)) {
        // Cached by an earlier version: that viewer would open the file without the chosen values.
        template = await refreshTemplate();
        if (template && !supportsInputs(template)) {
          deps.announce('Could not export current values: the viewer is out of date. Reload TypeBridge and try again, or export with the author’s values.');
          return;
        }
      }
      if (!template) {
        deps.announce('Could not export interactive HTML: the viewer could not be loaded. Connect to the internet and try again.');
        return;
      }
      let html: string;
      try {
        html = exportStandalone(template, { title: title.slice(0, 150), text, format: format ?? 'plain', ...values });
      } catch {
        deps.announce(`Could not export interactive HTML: the document ${values.inputs ? 'with its current values ' : ''}is larger than 2 MB.`);
        return;
      }
      downloadText(safeFilename(title) + '.html', html, 'text/html;charset=utf-8');
      deps.announce(values.inputs ? 'Interactive HTML exported with current values' : 'Interactive HTML exported');
    } finally {
      exportHtml.disabled = false;
    }
  });
  setupActivePressCopy(deps);
  const importFile = document.querySelector<HTMLInputElement>('#import-file')!;
  document.querySelector<HTMLButtonElement>('#import-draft')!.addEventListener('click', () => { if (!deps.isViewMode()) importFile.click(); });
  importFile.addEventListener('change', async () => {
    if (deps.isViewMode()) { importFile.value = ''; return; }
    const file = importFile.files?.[0];
    importFile.value = '';
    if (!file) return;
    try {
      if (file.size > MAX_IMPORT_BYTES) throw new Error('File exceeds 5 MB');
      const doc = parseImportFile(file.name, await file.text());
      if (!await deps.confirmImport()) return;
      const switched = await deps.importDocument(doc);
      // Always confirm the import; keep a conflict notice that the switch flush created.
      deps.announce(
        switched.opened ? 'Imported as a new document' : 'Import saved in Documents; current text was kept',
        { keepConflict: switched.conflict },
      );
    } catch (error) {
      deps.announce('Import failed: ' + (error instanceof Error ? error.message : String(error)));
    }
  });
}
