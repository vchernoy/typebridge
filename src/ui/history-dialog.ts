/**
 * Documents → This document → History… (#37): the older versions kept in this browser, each
 * compared with the current text. A version opens only as a new document, so nothing here can
 * change the shown one.
 */
import type { DocumentFormat } from '../editor/document-fields';
import { diffText, foldSame, type DiffPart } from '../editor/text-diff';
import { deleteVersions, getVersion, keepHistory, listVersions, type StoredVersion, type VersionInfo } from '../editor/versions';
import { askConfirmChoice } from './confirm-dialog';

type Shown = { id: string; title: string; text: string; format: DocumentFormat; private: boolean };

export type HistoryDialogDeps = {
  database: () => IDBDatabase | undefined;
  /** The document in this window, with its text as it is now, saved or not. */
  shown: () => Shown;
  isViewMode: () => boolean;
  createDocument: (content: { title: string; text: string; format: DocumentFormat }) => Promise<{ opened: boolean; conflict: boolean }>;
  announce: (text: string, options?: { keepConflict?: boolean; kind?: 'failure' }) => void;
  returnFocus: () => HTMLElement;
};

/** How much of a text that is too large to compare is shown. */
const PLAIN_MAX_CHARS = 100_000;
/** Comparing long texts takes a moment, so held arrow keys compare only the version they stop on. */
const CHOICE_PAUSE_MS = 100;

const when = (time: number): string => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const characters = (count: number): string => `${count.toLocaleString()} ${count === 1 ? 'character' : 'characters'}`;

/** Length of a version, and how much it differs from the version before it. */
export function sizeText(version: Pick<VersionInfo, 'size'>, before: Pick<VersionInfo, 'size'> | undefined): string {
  const length = version.size / 2;
  if (!before) return characters(length);
  const change = length - before.size / 2;
  return `${characters(length)}, ${change === 0 ? 'same length' : (change > 0 ? '+' : '−') + Math.abs(change).toLocaleString()}`;
}

/** What changed since the version, for the line above the comparison. */
export function changeSummary(parts: readonly DiffPart[]): string {
  const count = (kind: DiffPart['kind']): number => parts.reduce((sum, part) => sum + (part.kind === kind ? part.text.length : 0), 0);
  const added = count('new'), removed = count('old');
  if (!added && !removed) return 'The text is the same as now.';
  return `Since this version: ${characters(added)} added, ${removed.toLocaleString()} removed. Struck through: only in this version. Underlined: only in the current text.`;
}

/** Why there is nothing new, or nothing at all. */
function historyNote(shown: Shown, count: number): string {
  const intro = count ? 'Older versions of this document in this browser. Opening one creates a new document; this one does not change.' : 'No older versions yet.';
  if (shown.private) return `${intro} Nothing new is kept while the document is private.`;
  if (!keepHistory()) return `${intro} Document history is turned off in Settings → Saving.`;
  return count ? intro : `${intro} While you edit a saved document, an older version is kept at most every 30 minutes.`;
}

function renderParts(parts: readonly DiffPart[]): Node[] {
  return parts.flatMap(({ kind, text }, index): Node[] => {
    if (kind !== 'same') return [Object.assign(document.createElement(kind === 'old' ? 'del' : 'ins'), { textContent: text })];
    const folded = parts.length > 1 ? foldSame(text, index === 0, index === parts.length - 1) : undefined;
    if (!folded) return [document.createTextNode(text)];
    const gap = Object.assign(document.createElement('span'), { className: 'history-gap', textContent: `${folded.hidden.toLocaleString()} unchanged lines` });
    return [document.createTextNode(folded.head), gap, document.createTextNode(folded.tail)];
  });
}

type Choice = { open: StoredVersion } | 'delete' | undefined;

/** Resolves with the version to open, 'delete', or undefined when closed (Close or Escape). */
function showHistory(shown: Shown, versions: readonly VersionInfo[], read: (revision: number) => Promise<StoredVersion | undefined>, returnFocus: HTMLElement, focusDelete: boolean): Promise<Choice> {
  return new Promise(resolve => {
    let choice: Choice;
    const button = (id: string, label: string, choose: () => Choice): HTMLButtonElement => {
      const element = Object.assign(document.createElement('button'), { id, type: 'button', textContent: label });
      element.addEventListener('click', () => { choice = choose(); dialog.close(); });
      return element;
    };
    const dialog = Object.assign(document.createElement('dialog'), { id: 'history-dialog', className: 'template-dialog history-dialog' });
    dialog.setAttribute('aria-labelledby', 'history-title');
    dialog.setAttribute('aria-describedby', 'history-note');
    const title = Object.assign(document.createElement('h2'), { id: 'history-title', textContent: 'History' });
    const note = Object.assign(document.createElement('p'), { id: 'history-note', textContent: historyNote(shown, versions.length) });
    const actions = Object.assign(document.createElement('div'), { className: 'template-actions history-actions' });
    const close = button('history-close', 'Close', () => undefined);
    dialog.append(title, note);
    if (versions.length) {
      const list = Object.assign(document.createElement('fieldset'), { className: 'history-versions' });
      list.setAttribute('aria-label', 'Versions');
      const summary = document.createElement('p');
      summary.setAttribute('role', 'status');
      const text = Object.assign(document.createElement('div'), { className: 'history-text', tabIndex: 0, hidden: true });
      text.setAttribute('role', 'region');
      text.setAttribute('aria-label', 'Selected version compared with the current text');
      let selected: StoredVersion | undefined, request = 0;
      const open = button('history-open', 'Open as new document', () => selected && { open: selected });
      const remove = button('history-delete', 'Delete history…', () => 'delete');
      const select = async (info: VersionInfo, pause = 0): Promise<void> => {
        const current = ++request;
        selected = undefined; open.disabled = true;
        // The first version is chosen before the dialog is in the page, so look only after a pause.
        if (pause) {
          await new Promise(done => setTimeout(done, pause));
          if (current !== request || !dialog.isConnected) return;
        }
        const version = await read(info.revision).catch(() => undefined);
        if (current !== request || !dialog.isConnected) return;
        text.hidden = !version;
        if (!version) { summary.textContent = 'This version could not be read.'; return; }
        selected = version; open.disabled = false;
        const parts = diffText(version.text, shown.text);
        const then = [
          ...(version.title === shown.title ? [] : [`Title then: “${version.title}”.`]),
          ...((version.format ?? 'plain') === shown.format ? [] : [`Format then: ${version.format === 'markdown' ? 'Markdown' : 'Plain text'}.`]),
        ];
        const cut = !parts && version.text.length > PLAIN_MAX_CHARS;
        summary.textContent = [
          parts ? changeSummary(parts) : `The texts are too large to compare, so this is the version without highlighting.${cut ? ' Only its beginning is shown; open it as a new document to see all of it.' : ''}`,
          ...then,
        ].join(' ');
        text.replaceChildren(...(parts ? renderParts(parts) : [document.createTextNode(version.text.slice(0, PLAIN_MAX_CHARS))]));
        text.scrollTop = 0;
      };
      versions.forEach((info, index) => {
        const label = document.createElement('label');
        const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'history-version', value: String(info.revision), checked: index === 0 });
        radio.addEventListener('change', () => { void select(info, CHOICE_PAUSE_MS); });
        label.append(
          radio,
          Object.assign(document.createElement('strong'), { textContent: when(info.savedAt) }),
          Object.assign(document.createElement('span'), { textContent: sizeText(info, versions[index + 1]) }),
        );
        list.append(label);
      });
      actions.append(remove, close, open);
      dialog.append(list, summary, text);
      void select(versions[0]!);
    } else actions.append(close);
    dialog.append(actions);
    // Keep keys inside the modal, like the template chooser: Escape stays the dialog's own.
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(choice);
      if (returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    ((focusDelete ? dialog.querySelector<HTMLElement>('#history-delete') : dialog.querySelector<HTMLElement>('input')) ?? close).focus();
  });
}

export function setupHistoryDialog(deps: HistoryDialogDeps): void {
  let busy = false;
  async function run(): Promise<void> {
    const db = deps.database();
    const returnFocus = deps.returnFocus();
    if (!db) { deps.announce('Document history cannot be read: browser storage cannot be used.'); return; }
    const { id } = deps.shown();
    // The dialog closes for the question, which would open beneath it, and comes back when it is declined.
    for (let focusDelete = false; ; focusDelete = true) {
      let choice: Choice;
      try {
        const versions = await listVersions(db, id);
        const shown = deps.shown();
        // The question before closing this window may have opened meanwhile; History would cover it.
        if (shown.id !== id || document.querySelector('.confirm-backdrop')) return;
        choice = await showHistory(shown, versions, revision => getVersion(db, id, revision), returnFocus, focusDelete);
      } catch { deps.announce('Document history could not be read.', { kind: 'failure' }); return; }
      if (!choice) return;
      if (choice !== 'delete') { await openVersion(choice.open); return; }
      if (!await askConfirmChoice({
        title: 'Delete this document’s history?',
        message: 'Permanently delete all older versions of this document in this browser. The document itself stays as it is.',
        confirmLabel: 'Delete history', cancelLabel: 'Keep history', returnFocus,
      })) continue;
      try { await deleteVersions(db, id); deps.announce('Document history deleted.', { keepConflict: true }); }
      catch { deps.announce('Could not delete the document history.', { keepConflict: true, kind: 'failure' }); }
      return;
    }
  }
  async function openVersion(version: StoredVersion): Promise<void> {
    const date = when(version.savedAt);
    try {
      const created = await deps.createDocument({ title: `${version.title} (${date})`, text: version.text, format: version.format ?? 'plain' });
      deps.announce(
        created.opened ? `Opened the version of ${date} as a new document.` : `The version of ${date} was saved in Documents as a new document; current text was kept.`,
        { keepConflict: created.conflict },
      );
    } catch { deps.announce('Could not create the document: browser storage cannot be used.'); }
  }
  document.querySelector<HTMLButtonElement>('#open-history')!.addEventListener('click', () => {
    if (deps.isViewMode() || busy) return;
    busy = true;
    void run().finally(() => { busy = false; });
  });
}
