import { createEditableInputs, type EditableInputAccess } from './editable-inputs';
import { renderFailureText } from './render-failure';
import type { createEditDiagnostics } from './edit-diagnostics';
import type { SourceGutter } from '../ui/source-gutter';
import { lineStarts, offsetForLineColumn } from '../editor/goto-line';
import { documentFormat } from '../editor/document-fields';
import type { StoredDraft } from '../editor/indexeddb';

export function setupMarkdownView(deps: {
  key: string;
  /** Live windows own their presentation in memory, not a reused ordinary hint. */
  memoryView?: 'edit' | 'rendered';
  inputAccess: () => EditableInputAccess;
  shown: () => StoredDraft;
  text: () => string;
  changedView: (rendered: boolean) => void;
  canChangeView: () => boolean;
  revealSelection: () => void;
  createChecker: typeof createEditDiagnostics;
  sourceGutter?: SourceGutter;
}) {
  const switcher = document.querySelector<HTMLElement>('#document-view')!;
  const editButton = document.querySelector<HTMLButtonElement>('#document-view-edit')!;
  const previewButton = document.querySelector<HTMLButtonElement>('#document-view-preview')!;
  const source = document.querySelector<HTMLElement>('.editor-shell')!;
  const root = document.querySelector<HTMLElement>('#rendered-document')!;
  const problems = document.querySelector<HTMLElement>('#render-problems')!;
  const list = document.querySelector<HTMLElement>('#render-problem-list')!;
  const field = document.querySelector<HTMLTextAreaElement>('#editor')!;
  const editProblems = document.querySelector<HTMLDetailsElement>('#edit-problems')!;
  const editSummary = document.querySelector<HTMLElement>('#edit-problems-summary')!;
  const editList = document.querySelector<HTMLElement>('#edit-problem-list')!;
  const checkStatus = document.querySelector<HTMLElement>('#edit-problems-status')!;
  let diagnosticSource: { id: string; text: string } | undefined;
  let composing = false;
  function isCurrent() {
    const draft = deps.shown();
    return pageActive && !renderedView() && !composing && documentFormat(draft) === 'markdown' &&
      diagnosticSource?.id === draft.id && diagnosticSource.text === deps.text();
  }
  function renderedView() { return !root.hidden; }
  const checker = deps.createChecker(reply => {
    if (!isCurrent()) return;
    if (reply.kind === 'unavailable') {
      checkStatus.textContent = 'Live problems check unavailable for this source.';
      checkStatus.hidden = false;
      return;
    }
    const messages = reply.messages;
    deps.sourceGutter?.messages(deps.text(), messages);
    if (!messages.length) return;
    const errors = messages.filter(message => message.severity === 'error').length;
    const warnings = messages.length - errors;
    editSummary.textContent = `Problems: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`;
    const checkedSource = diagnosticSource;
    const lineCount = lineStarts(deps.text()).length;
    for (const message of messages) {
      const row = document.createElement('div');
      const position = message.line !== undefined && Number.isSafeInteger(message.line) && message.line > 0 && message.line <= lineCount;
      const column = message.column !== undefined && Number.isSafeInteger(message.column) && message.column > 0 ? message.column : 1;
      const diagnostic = document.createElement(position ? 'button' : 'span');
      diagnostic.className = 'edit-problem';
      diagnostic.dataset.severity = message.severity;
      diagnostic.textContent = `${message.severity === 'error' ? 'Error' : 'Warning'}${position ? ` ${message.line}:${column}` : ''} — ${message.message}`;
      if (diagnostic instanceof HTMLButtonElement) {
        diagnostic.type = 'button';
        diagnostic.addEventListener('click', () => {
          if (!isCurrent() || diagnosticSource !== checkedSource || !deps.canChangeView()) return;
          field.focus();
          // Focus may trigger document ownership handoff. Recheck before using coordinates.
          if (!isCurrent() || diagnosticSource !== checkedSource) return;
          const { offset } = offsetForLineColumn(deps.text(), message.line!, column);
          field.setSelectionRange(offset, offset);
          deps.revealSelection();
        });
      }
      row.append(diagnostic); editList.append(row);
    }
    editProblems.hidden = false;
  });
  function stopDiagnostics(): void {
    checker.stop();
    diagnosticSource = undefined;
    deps.sourceGutter?.clear();
    editProblems.hidden = true;
    editList.replaceChildren();
    checkStatus.hidden = true;
    checkStatus.textContent = '';
  }
  let focusInputs: string | undefined;
  const inputState = createEditableInputs(deps.inputAccess, () => { focusInputs = deps.shown().id; previous = ''; sync(); });
  let attachment: Awaited<ReturnType<typeof inputState.prepare>> | undefined;
  let preferred = deps.memoryView ?? 'edit';
  if (!deps.memoryView) try { if (sessionStorage.getItem(deps.key) === 'rendered') preferred = 'rendered'; } catch { /* Edit fallback. */ }
  let generation = 0;
  let previous = '';
  let live: ReturnType<typeof import('./active-renderer').mountDocument> | undefined;
  let renderer: ReturnType<typeof import('./active-renderer').createDocumentRenderer> | undefined;
  let acceptedSource: { id: string; text: string; quizSeeds: ReadonlySet<string | undefined> } | undefined;
  let visibleDocumentId: string | undefined;
  let visibleStage: HTMLElement | undefined;
  let pendingHost: HTMLElement | undefined;
  let pageActive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    generation++; clearTimeout(timer); stopDiagnostics(); renderer?.cancel();
    attachment?.destroy(); attachment = undefined; live?.destroy(); live = undefined;
    pendingHost?.remove(); pendingHost = undefined;
    if (visibleStage) {
      visibleStage.inert = true;
      for (const control of visibleStage.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement>('input, button, select, textarea')) control.disabled = true;
    }
  };
  function edit(): void {
    preferred = 'edit';
    if (!deps.memoryView) try { sessionStorage.setItem(deps.key, preferred); } catch { /* Per-window preference is optional. */ }
    sync();
  }
  async function render(text: string): Promise<void> {
    const started = generation;
    if (!visibleStage) root.textContent = 'Rendering…';
    problems.hidden = true; problems.replaceChildren(list); list.replaceChildren();
    try {
      const { createDocumentRenderer, mountDocument } = await import('./active-renderer');
      if (generation !== started) return;
      renderer ??= createDocumentRenderer();
      const rendered = await renderer.render(text, navigator.language);
      if (generation !== started) return;
      const documentId = deps.shown().id;
      const prepared = await inputState.prepare(documentId, () => generation === started);
      if (generation !== started) { prepared.destroy(); return; }
      attachment = prepared;
      // Mount with the same reading styles/width, without replacing the last accepted image.
      // Keep the pending controls out of both focus and the displayed root's selectors.
      const host = document.createElement('div'); host.className = root.className;
      host.dataset.previewStaging = ''; host.inert = true; host.setAttribute('aria-hidden', 'true');
      Object.assign(host.style, { visibility: 'hidden', position: 'fixed', left: '-100000px', top: '0', width: `${root.getBoundingClientRect().width}px` });
      const stage = document.createElement('div'); host.append(stage); root.after(host); pendingHost = host;
      live = mountDocument(stage, rendered, navigator.language, prepared.initialInputs, prepared.initialQuiz);
      await live.settled();
      if (generation !== started) return;
      prepared.bind(live); acceptedSource = { id: documentId, text, quizSeeds: live.quizSeeds };
      root.replaceChildren(stage); host.remove(); pendingHost = undefined;
      visibleStage = stage; visibleDocumentId = documentId;
      root.removeAttribute('aria-busy');
      // WebKit can retain focus on the now-hidden Load button during remount.
      // Return it to Reset, but preserve an explicit move to another control.
      const load = document.querySelector<HTMLButtonElement>('#editable-input-load');
      const focusRetired = document.activeElement === document.body || (load?.hidden && document.activeElement === load);
      if (focusInputs === deps.shown().id && focusRetired) document.querySelector<HTMLButtonElement>('#editable-input-reset')?.focus({ preventScroll: true });
      focusInputs = undefined;
      for (const message of live.messages) {
        const li = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = `${message.line ?? 1}:${message.column ?? 1} — ${message.message}`;
        button.addEventListener('click', () => {
          edit();
          const lines = text.split('\n');
          const line = Math.max(0, Math.min(lines.length - 1, (message.line ?? 1) - 1));
          const offset = lines.slice(0, line).reduce((n, s) => n + s.length + 1, 0) + Math.min(lines[line].length, Math.max(0, (message.column ?? 1) - 1));
          field.focus(); field.setSelectionRange(offset, offset);
        });
        li.append(button); list.append(li);
      }
      if (live.messages.length) {
        const details = document.createElement('details');
        const summary = document.createElement('summary'); summary.textContent = 'Rendering problems';
        details.append(summary, list); problems.replaceChildren(details);
      }
      problems.hidden = !live.messages.length;
    } catch (error) {
      if (generation === started) {
        acceptedSource = undefined; attachment?.destroy(); attachment = undefined; live?.destroy(); live = undefined;
        pendingHost?.remove(); pendingHost = undefined; visibleStage = undefined; visibleDocumentId = undefined;
        root.removeAttribute('aria-busy'); root.textContent = `${renderFailureText(error)} Switch to Edit to read the source.`;
      }
    }
  }
  function sync(): void {
    inputState.check();
    const draft = deps.shown();
    const markdown = documentFormat(draft) === 'markdown';
    const rendered = markdown && preferred === 'rendered';
    switcher.hidden = !markdown;
    editButton.setAttribute('aria-pressed', String(!rendered));
    previewButton.setAttribute('aria-pressed', String(rendered));
    source.hidden = rendered; root.hidden = !rendered;
    deps.changedView(rendered);
    const text = deps.text();
    const key = JSON.stringify([draft.id, markdown, rendered, composing, text]);
    if (key === previous) return;
    const retain = rendered && visibleDocumentId === draft.id && visibleStage?.parentElement === root;
    previous = key; stop(); problems.hidden = true;
    if (!retain) { visibleStage = undefined; visibleDocumentId = undefined; root.replaceChildren(); }
    if (rendered) {
      root.setAttribute('aria-busy', 'true');
      timer = setTimeout(() => { void render(text); }, 120);
    }
    else {
      root.removeAttribute('aria-busy');
      root.replaceChildren(); problems.replaceChildren(list); list.replaceChildren();
      if (pageActive && markdown && !composing) {
        diagnosticSource = { id: draft.id, text };
        checker.check({ text, locale: navigator.language });
      }
    }
  }
  for (const [button, view] of [[editButton, 'edit'], [previewButton, 'rendered']] as const) {
    button.addEventListener('click', () => {
      if (!deps.canChangeView()) return;
      preferred = view;
      if (!deps.memoryView) try { sessionStorage.setItem(deps.key, preferred); } catch { /* Optional. */ }
      sync();
    });
  }
  for (const event of ['input', 'historychange']) field.addEventListener(event, sync);
  field.addEventListener('compositionstart', () => { composing = true; sync(); });
  field.addEventListener('compositionend', () => { composing = false; sync(); });
  window.addEventListener('pagehide', () => { pageActive = false; stop(); renderer?.close(); });
  window.addEventListener('pageshow', event => { if (event.persisted) { pageActive = true; previous = ''; sync(); } });
  function currentSource() {
    const draft = deps.shown();
    if (pageActive && documentFormat(draft) === 'markdown' && acceptedSource?.id === draft.id && acceptedSource.text === deps.text()) return acceptedSource;
  }
  return { sync, edit,
    /** Preview is the shown view, whether or not its values could be read yet. */
    previewOpen: () => !root.hidden,
    /** Only share values accepted against this exact document and source. */
    captureInputs() {
      const source = currentSource();
      if (!source) return;
      const snapshot = inputState.capture();
      const quizSeeds = source.quizSeeds;
      return snapshot && { ...snapshot, values: snapshot.values.filter(([name]) => !quizSeeds.has(name)) };
    },
    /** Quiz attempts (#327) under the same exact-document/source rule; only shared beside inputs. */
    captureQuiz() {
      if (!currentSource()) return;
      return inputState.captureQuiz();
    },
  };
}
