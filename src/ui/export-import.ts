import { documentFormat, type DocumentFormat } from '../editor/document-fields';
import { DATA_SLOT, exportStandalone } from '../standalone/document';

const STANDALONE_TEMPLATE_URL = '/standalone-template.html';

/** A response that is not the viewer (a fallback page, say) must not stay in the offline cache. */
async function forgetCachedTemplate(): Promise<void> {
  try {
    for (const name of await caches.keys()) {
      if (name.startsWith('typebridge-')) await (await caches.open(name)).delete(STANDALONE_TEMPLATE_URL, { ignoreVary: true });
    }
  } catch { /* No Cache Storage here; nothing was cached. */ }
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
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type ExportImportDeps = {
  /** Title (or the Untitled default) and text currently shown. */
  exportSurface: () => { title: string; text: string; format?: DocumentFormat };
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
  // Readers start from the calc defaults; inputs entered here are not included.
  const exportHtml = document.querySelector<HTMLButtonElement>('#export-html')!;
  exportHtml.addEventListener('click', async () => {
    const { title, text, format } = deps.exportSurface();
    exportHtml.disabled = true;
    try {
      let template: string;
      try {
        const response = await fetch(STANDALONE_TEMPLATE_URL);
        if (!response.ok) throw new Error(String(response.status));
        template = await response.text();
        // Exactly one data slot: anything else is not the viewer, whatever the HTTP status said.
        if (template.split(DATA_SLOT).length !== 2) {
          await forgetCachedTemplate();
          throw new Error('Not the viewer template');
        }
      } catch {
        deps.announce('Could not export interactive HTML: the viewer could not be loaded. Connect to the internet and try again.');
        return;
      }
      let html: string;
      try {
        html = exportStandalone(template, { title: title.slice(0, 150), text, format: format ?? 'plain' });
      } catch {
        deps.announce('Could not export interactive HTML: the document is larger than 2 MB.');
        return;
      }
      downloadText(safeFilename(title) + '.html', html, 'text/html;charset=utf-8');
      deps.announce('Interactive HTML exported');
    } finally {
      exportHtml.disabled = false;
    }
  });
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
