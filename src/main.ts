import { bindTypingModeControl } from './ui/typing-mode-control';
import { installEditorSharedReuse } from './view/editor-shared-reuse';
import { sharedCopyRecoveryExclusions } from './read/shared-copy-recovery';
import { setupSharedLibrary, setupRememberSharedPreference } from './ui/shared-library';
import { setupShortLinkSettings } from './ui/short-link-settings';
import { setupSharedByMe } from './ui/shared-by-me';
import { clearCreatedShortLinkText } from './editor/short-link';
import { clearedNoticeText, installStorageClearReload, takeClearedNotice } from './ui/storage-clear-reload';
import { clearDocumentMetadata, notifyStorageClear, onStorageClear } from './editor/clear-data';
import { setupClearLocalData } from './ui/clear-local-data';
import { createDocumentSearch, restoreDocumentTitle } from './view/document-search';
import { sameFields } from './editor/document-fields';
import { setupAppearance } from './ui/appearance';
import { setupWindowLayoutSetting } from './ui/window-layout-setting';
import { setupResetSettings } from './ui/reset-settings';
import { createPreferenceWarning } from './ui/preference-warning';
import { setupTabIndent } from './ui/tab-indent';
import { applyPrefs } from './view/prefs-apply';
import { watchForUpdates } from './ui/update-notice';
import { afterPageLoad } from './view/after-page-load';
import { claimExistingMainLiveHost } from './view/live-main-mount';
import { initializeLiveMirror, releaseLiveMirror } from './view/live-mirror-boot';
import { createLiveMainControls } from './view/live-main-controls';
import type { createLiveDocumentSession } from './view/live-document-session';
import { createMainLiveSurface, editorHostTitle } from './view/live-main-surface';
import { SHORTCUTS } from './editor/keyboard-shortcuts';
import { setupKeyboardShortcuts } from './ui/keyboard-shortcuts';
import './style.css';
import { Editor } from './editor/editor';
import { createStatusLine } from './ui/status-line';
import { createReloadBackup } from './view/reload-backup';
import { createEditorState } from './view/editor-state';
import { createViewerMode } from './view/viewer-mode';
import { createSaver } from './view/saver';
import { createChangeWriter } from './view/change-writer';
import { createAutosaveToggle, type AutosaveToggle } from './view/autosave-toggle';
import { createDocumentActions } from './view/documents';
import { createRecovery } from './view/recovery';
import { initializeDrafts } from './view/boot';
import { createDocumentSync } from './view/document-sync';
import { createLeaveGuards } from './view/leave-guards';
import { createEditAccess } from './view/edit-access';
import { createTakeover } from './view/takeover';
import { createTitleEditing } from './ui/title-edits';
import { setupDeletedInput } from './view/deleted-input';
import { setupMarkdownView } from './view/markdown-view';
import { setupMarkdownOffer } from './ui/markdown-offer';
import { createEditDiagnostics } from './view/edit-diagnostics';
import { setupSourceGutter } from './ui/source-gutter';
import { chooseTemplate } from './ui/templates';
import { documentFormat, type DocumentFormat } from './editor/document-fields';
import { createHeldEdits } from './view/held-edits';
import { discardForHandoff } from './view/handoff-discard';
import { installEmbedHooks } from './view/embed-hooks';
import { draftBadges, draftEditedLabel, draftListName, draftMatchesQuery, draftTextPreview } from './editor/draft-list';
import {
  ACTIVE_DRAFT_KEY_BASE,
  AUTOSAVE_PREF_KEY,
  UNTITLED_TITLE,
  configureActiveDraftKey,
  newDraft,
  clearActiveDraftId,
  setActiveDraftId,
} from './editor/drafts';
import {
  documentAutosaveChecked,
  privateNow,
  newPrivateDocument,
  privateSessionOn,
  setPrivateSessionOn,
} from './editor/privacy';
import { nextUntitledTitle } from './editor/untitled-title';
import { askConfirmChoice } from './ui/confirm-dialog';
import { listStoredDrafts, getStoredDraft, commitOrCreateConflictCopy, appendChange, salvageChanges, clearDocumentChanges, openDraftDatabase, commitDraft, type StoredDraft } from './editor/indexeddb';
import { createVersionKeeper, keepHistory } from './editor/versions';
import { setupHistoryDialog } from './ui/history-dialog';
import { setupHistorySetting } from './ui/history-setting';
import { installFocusHandoff, type FocusHandoffController } from './view/focus-handoff';
import { createSinglePaneWorkspace, PRIMARY_PANE_ID } from './view/workspace';
import {
  commandAllowedOnPane,
  contentCommandStillCurrent,
  type CommandGeneration,
} from './view/session';
import { clearRecovery, listRecovery, writeRecovery } from './editor/recovery';
import { lineColumnAtOffset } from './editor/goto-line';
import { setupLayout } from './ui/layout';
import { setupSearch } from './ui/search';
import { setupRules } from './ui/rules';
import { setupTransliteration } from './ui/transliteration';
import { openSettingsTo, setupSettings } from './ui/settings';
import { DocumentList } from './ui/document-list';
import { setupDocumentMenu } from './ui/document-menu';
import { setupMoreMenu } from './ui/more-menu';
import { installEscapeLayers, registerEscapeLayer } from './ui/escape-layers';
import { setupWritingPosition } from './editor/writing-position';
import { parseComparisonRoute } from './view/route';
import { parseWindowId, scopeSessionKey, writingPositionNamespace } from './view/window-id';
import { editorWindowApi, exposeEditorWindowApi, hostPageApi, testKnob, type HostWindow } from './view/embed-api';
import { setupExportImport } from './ui/export-import';
import { openShareDialog } from './ui/share-dialog';
import { setupComparisonOpen } from './ui/comparison-open';
import { setupFindGotoBars } from './ui/find-goto-bars';
import { parseEmbedMode } from './view/embed';
import { notifyPrefsChanged, onPrefsChanged } from './view/prefs-sync';
import { SIGNAL_POLL_INTERVAL_MS } from './view/signals';
import { formatDocumentStats } from './editor/document-stats';
// The actual ordinary main can be entered with a one-shot disabled/local
// Live host lease. Direct/missing/cancelled live imports NEVER fall back.
const liveClaim = claimExistingMainLiveHost();
if (liveClaim.kind === 'blocked') throw new Error('Live editor mount unavailable');
const liveLease = liveClaim.kind === 'live' ? liveClaim.lease : undefined;
const liveSeed = liveLease?.seed;
let liveRemoteBlocked = !!liveLease;
let liveLocalReleased = false;
let liveSession: ReturnType<typeof createLiveDocumentSession> | undefined;
// Companion routing is parsed before any ordinary open/restore path (#159 W2).
// Only an absent mode is ordinary boot; invalid mode/doc takes the no-write viewer path.
const route = parseComparisonRoute(window.location.search);
const viewMode = liveSeed ? liveSeed.mode === 'view' : route.kind !== 'ordinary';
const requestedViewId = route.kind === 'viewer' ? route.documentId : undefined;
/** #175 step 2: same-tab iframe instances share sessionStorage — scope keys by window id. */
const windowId = parseWindowId(window.location.search);
if (windowId) document.documentElement.dataset.windowId = windowId;
/** #175 step 3: host page owns Settings panel + update notice; editor runs embedded. */
const embedded = !liveLease && parseEmbedMode(window.location.search);
if (embedded) document.documentElement.dataset.embed = '1';
/** This window's origin on shared preference broadcasts, so it ignores its own echo. */
const prefsOrigin = embedded ? `window:${windowId ?? 'main'}` : 'standalone';
// Host windows (#175 follow-up): one compact row (▾, Saved, editing tools, Focus) so the
// text gets the window's height. The window title bar already names the document.
if (embedded) {
  const topbar = document.querySelector<HTMLElement>('.topbar');
  const toolbar = document.querySelector<HTMLElement>('.toolbar');
  const topActions = topbar?.querySelector<HTMLElement>('.top-actions');
  if (topbar && toolbar && topActions) topbar.insertBefore(toolbar, topActions);
}

/**
 * #175 step 10: drop obsolete split prefs; migrate pane-B text backups to the
 * recovery journal before removing them so an update reload cannot destroy the
 * only copy of unsaved pane-B text. Never touch IndexedDB documents.
 */
if (!liveLease) try { localStorage.removeItem('typebridge.split.v1'); } catch { /* Optional. */ }
// #256 (reverted) left reload-discard keys; the session one can hold a journal with text (#257).
// Reading `localStorage`/`sessionStorage` itself throws when storage is blocked: stay inside the try.
if (!liveLease) for (const [area, prefix] of [['session', 'typebridge.reloadDiscard.v1.'], ['local', 'typebridge.reloadDiscardPending.v1.']] as const) {
  try {
    const storage = area === 'session' ? sessionStorage : localStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) storage.removeItem(key);
    }
  } catch { /* Optional cleanup. */ }
}
if (!liveLease) try {
  const doomed: string[] = [];
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i);
    if (key === 'typebridge.pendingDraft.paneB.v1' || key?.startsWith('typebridge.pendingDraft.paneB.v1::')) {
      doomed.push(key);
    }
  }
  for (const key of doomed) {
    let remove = false;
    try {
      const raw = sessionStorage.getItem(key);
      const value: unknown = JSON.parse(raw ?? 'null');
      if (!value || typeof value !== 'object') {
        remove = true;
      } else {
        const draft = value as Partial<StoredDraft>;
        const usable = typeof draft.id === 'string' && !!draft.id
          && typeof draft.title === 'string'
          && typeof draft.text === 'string'
          && typeof draft.updatedAt === 'number' && Number.isFinite(draft.updatedAt)
          && Number.isSafeInteger(draft.revision) && (draft.revision ?? -1) >= 0;
        if (!usable || draft.text!.length === 0) {
          // Empty or unparseable leftovers are safe to drop.
          remove = true;
        } else {
          writeRecovery(localStorage, {
            token: crypto.randomUUID(),
            tab: `split-pane-b-migrate.${crypto.randomUUID()}`,
            documentId: draft.id!,
            revision: draft.revision!,
            timestamp: draft.updatedAt!,
            title: draft.title!.trim() || UNTITLED_TITLE,
            text: draft.text!,
          });
          remove = true;
        }
      }
    } catch {
      // Migration failed — keep the sessionStorage key so text is not lost.
      remove = false;
    }
    if (remove) sessionStorage.removeItem(key);
  }
} catch { /* Optional. */ }
if (!liveLease) configureActiveDraftKey(scopeSessionKey(ACTIVE_DRAFT_KEY_BASE, windowId));
const updateDismissKey = scopeSessionKey('typebridge.updateNotice.dismissed.v1', windowId);
// Minted per page load and never read from sessionStorage, which duplicated tabs can clone.
const instanceId = crypto.randomUUID();
document.documentElement.dataset.instanceId = instanceId;
/** Core document state shared with the split-out modules (view/editor-state.ts). */
const state = createEditorState();
/**
 * The Autosave change handler (view/autosave-toggle.ts), created once its dependencies exist.
 * Declared here because syncAutosaveControl runs during module init, before that point.
 */
// eslint-disable-next-line prefer-const -- assigned once later; a const here would be read before it is set.
let autosaveToggle: AutosaveToggle | undefined;
const webLocks: LockManager | undefined = typeof navigator.locks?.request === 'function' ? navigator.locks : undefined;
/** True while this window must not change the displayed document. */
/** True when the UI must refuse mutations (viewer, non-owner, or frozen for ownership transfer). */
let renderedMode = false;
let markdownView: ReturnType<typeof setupMarkdownView> | undefined = undefined;
let markdownOffer: ReturnType<typeof setupMarkdownOffer> | undefined = undefined;
const ownershipReadOnly = (): boolean => viewMode || liveRemoteBlocked || state.editBlock !== '' || state.transferFrozen;
const readOnlyNow = (): boolean => renderedMode || ownershipReadOnly();
/** Replays keys held while a deleted document is kept as a new one (set up with the input handlers). */
let drainDeletedInput: (() => void) | undefined;
const deletedBarElement = (): HTMLElement => document.querySelector<HTMLElement>('#deleted-bar')!;
/**
 * A clean window whose document another window or tab is editing. It looks like a normal
 * editor: no Read-only badge or notice; clicking, typing or using a control takes over
 * editing (focus handoff). Unsaved text here, Edit here warnings and real errors still show.
 */
const quietReader = (): boolean => !liveLease && !viewMode && state.editBlock === 'busy' && !workspace.dirty() && !state.deletedElsewhere;
// Do not delete pendingDraft/activeDraft on viewer boot: same-tab navigation from an editor
// writes those keys on pagehide for reload restore, and wiping them here would discard that
// backup. Cloned private keys for a new companion are stripped in openComparisonWindow before
// navigation; initializeViewer never reads pending/active hints.
const field = document.querySelector<HTMLTextAreaElement>('#editor')!;
const workspaceRoot = document.querySelector<HTMLElement>('main.workspace')!;
const workspace = createSinglePaneWorkspace({
  root: workspaceRoot,
  paneSurface: field,
});

// Escape layers must listen before Focus so editor Escape closes Settings/Find first (#132).
installEscapeLayers();
const { setFocusMode, restoreFocusMode, resetLayout, applyFocusModeOnly } = setupLayout(field, {
  getFocusTarget: () => field,
  focusToggleSurfaces: () => [field],
  onFocusModeChange: enabled => {
    if (!embedded || window.parent === window) return;
    try {
      hostPageApi()?.__typebridgeHostFocusMode?.(enabled, windowId ?? undefined);
    } catch { /* Cross-origin parent is out of scope. */ }
  },
});
if (!liveLease) setupSettings({ embedded });
// Embedded windows use the host page's Settings, which owns the account (#435).
if (!liveLease && !embedded && import.meta.env.VITE_ACCOUNT_API && import.meta.env.VITE_ACCOUNT_SIGN_IN) void import('./ui/account-settings').then((module) => module.installAccountSettings());
// Settings → Short links (#481): the owner key.
if (!liveLease && !embedded) setupShortLinkSettings();
let docSearchQuery = '';
if (!liveLease) {
  setupSharedLibrary(() => state.db);
  setupSharedByMe();
  setupRememberSharedPreference();
  setupHistorySetting();
}
// One document list, in the ▾ menu; Focus mode shows the same title bar (#104, #459).
const draftSelect = new DocumentList(document.querySelector<HTMLElement>('#drafts')!);
if (!liveLease) setupDocumentMenu(draftSelect, {
  onSearch: query => {
    docSearchQuery = query;
    renderDrafts();
  },
  onOpen: () => {
    void refreshDrafts().catch(() => { /* Keep the last list; the menu still works. */ });
  },
});
setupMoreMenu();
if (!liveLease) setupKeyboardShortcuts();
const editor = new Editor(field);
if (liveLease) {
  // Only existing editing/preview controls remain. Disable routes that could
  // open another document, publish a new portable link or show account data.
  for (const id of ['doc-menu-open', 'doc-menu', 'share-open', 'settings-open', 'settings-panel', 'keyboard-shortcuts', 'autosave', 'private-session', 'deleted-bar', 'edit-here-bar']) {
    const control = document.getElementById(id);
    if (control) { control.inert = true; control.style.display = 'none'; }
  }
}
/** Declared early: syncMutationControls runs during module init before draft locals. */
const autosave = document.querySelector<HTMLInputElement>('#autosave')!;
const privateMarker = document.querySelector<HTMLElement>('#private-marker')!;
const privateSession = document.querySelector<HTMLInputElement>('#private-session');
/** Write gate: false while privateNow (#257). */
function mayWrite(): boolean {
  // The consented local mirror may finish preservation after remote detach.
  // The remote session has its own stricter lease/visibility gate.
  return (!liveLease || (liveSeed?.mode === 'edit' && !liveLocalReleased)) && !state.storageCleared && !privateNow(state.active);
}

if (viewMode) {
  editor.setReadOnly(true);
  workspace.setPaneRole('readonly');
}

const enabled = document.querySelector<HTMLInputElement>('#enabled')!;
const conflictNotice = document.querySelector<HTMLElement>('#conflict-notice')!;
const statusSep = document.querySelector<HTMLElement>('#status-sep')!;
const status = document.querySelector<HTMLElement>('#status')!;
/** Shown until each preference that failed to save is saved (ui/preference-warning.ts, #57). */
const preferenceSaved = createPreferenceWarning(document.querySelector<HTMLElement>('#preference-warning')!);
const appearanceSettings = setupAppearance(preferenceSaved, { prefsOrigin });
const windowLayoutSettings = setupWindowLayoutSetting(preferenceSaved, { prefsOrigin });

const statusLine = createStatusLine({
  conflictNotice,
  statusSep,
  status,
  afterRender: () => { updateSaveIndicator(); },
  risk: () => ({
    storageProblem: state.storageProblem,
    dirty: workspace.dirty(),
    blocked: state.editBlock !== '',
    saveFailed: state.saveFailed,
    autosaveOn: mayWrite(),
  }),
  editBlock: () => state.editBlock,
  quietReader: () => quietReader(),
});
const {
  updateStatus, clearNotices, setSaveStatus, setRiskStatus,
  announceAction, showSaveState,
} = statusLine;
const count = document.querySelector<HTMLElement>('#count')!;
const caretPosition = document.querySelector<HTMLElement>('#caret-position')!;
const undo = document.querySelector<HTMLButtonElement>('#undo')!;
const redo = document.querySelector<HTMLButtonElement>('#redo')!;
/** Active editable session for shared chrome. */
function activeEditableSession(): { paneId: typeof PRIMARY_PANE_ID; role: 'editable' | 'readonly'; editor: Editor; field: HTMLTextAreaElement; canUndo: boolean; canRedo: boolean } {
  return {
    paneId: PRIMARY_PANE_ID,
    role: readOnlyNow() ? 'readonly' : 'editable',
    editor,
    field,
    canUndo: editor.canUndo,
    canRedo: editor.canRedo,
  };
}
/** Live token for delayed toolbar commands after content edits. */
function liveCommandState(): {
  sessionId: typeof workspace.sessionId;
  paneId: ReturnType<typeof workspace.activePaneId>;
  paneGeneration: number;
  sessionGeneration: number;
  contentRevision: number;
} {
  return {
    sessionId: workspace.sessionId,
    paneId: workspace.activePaneId(),
    paneGeneration: workspace.paneGeneration(),
    sessionGeneration: workspace.sessionGeneration(),
    contentRevision: workspace.contentRevision(),
  };
}
/** Shared chrome mutates the primary editable surface. */
function canMutatePrimary(): boolean {
  const target = activeEditableSession();
  return commandAllowedOnPane({
    activePaneId: workspace.activePaneId(),
    targetPaneId: target.paneId,
    role: target.role,
    mutatesDocument: true,
  });
}
/** Autosave is blocked for viewers and non-owners. */
function autosaveControlBlocked(): boolean {
  // Viewers never own the preference; keep the change handler gated too.
  if (liveLease || viewMode || state.transferFrozen || state.storageCleared) return true;
  return state.editBlock !== '';
}
function syncAutosaveControl(): void {
  const clearButton = document.querySelector<HTMLButtonElement>('#clear-document-data');
  if (clearButton) clearButton.disabled = state.active.revision < 1 || autosaveControlBlocked() || field.disabled;
  if (viewMode || autosaveToggle?.isActive()) return;
  // Global private session locks the per-document checkbox off (#257).
  const session = privateSessionOn();
  // Also disabled for a whole document switch, flush included (#97).
  autosave.disabled = session || autosaveControlBlocked() || state.transitioning;
  if (session) autosave.checked = false;
  autosaveToggle?.syncPrivateMarker();
}
function syncMutationControls(): void {
  // Comparison viewers own these attributes via applyViewerChrome; do not fight tests that
  // temporarily re-enable controls to prove handlers still refuse mutations.
  if (viewMode) return;
  const blocked = !canMutatePrimary();
  const target = activeEditableSession();
  // A quiet reader keeps these enabled; the click takes over editing, then runs.
  const controlsBlocked = blocked && !(quietReader() && !state.transferFrozen);
  undo.disabled = controlsBlocked || !target.canUndo;
  redo.disabled = controlsBlocked || !target.canRedo;
  for (const id of ['convert-cyrillic', 'convert-latin', 'clear', 'replace-one', 'replace-all'] as const) {
    document.querySelector<HTMLButtonElement>('#' + id)!.disabled = controlsBlocked;
  }
  syncAutosaveControl();
}
const syncHistory = () => { syncMutationControls(); };
field.addEventListener('historychange', syncHistory);
for (const [button, kind] of [[undo, 'undo'], [redo, 'redo']] as const) {
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', () => {
    if (!canMutatePrimary()) return;
    const target = activeEditableSession();
    if (kind === 'undo') target.editor.undo();
    else target.editor.redo();
    target.field.focus({ preventScroll: true });
  });
}
syncHistory();
for (const [id, direction] of [['convert-cyrillic', 'to-cyrillic'], ['convert-latin', 'to-latin']] as const) {
  const button = document.querySelector<HTMLButtonElement>('#' + id)!;
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', () => {
    if (!canMutatePrimary()) return;
    const target = activeEditableSession();
    if (!target.editor.convertSelection(direction)) announceAction('Select text to convert');
  });
}
field.addEventListener('keydown', event => {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key !== SHORTCUTS.convertCyrillic.key && key !== SHORTCUTS.convertLatin.key) return;
  if (!canMutatePrimary() || field.selectionStart === field.selectionEnd) return;
  event.preventDefault();
  editor.convertSelection(key === SHORTCUTS.convertCyrillic.key ? 'to-cyrillic' : 'to-latin');
});
function updateCaretPosition(): void {
  const { line, column, lineCount } = lineColumnAtOffset(field.value, field.selectionStart);
  caretPosition.textContent = `Ln ${line}, Col ${column} · ${lineCount} line${lineCount === 1 ? '' : 's'}`;
}
/** Keep shared chrome routed to the primary pane; refresh Find totals when needed. */
function activatePane(paneId: typeof PRIMARY_PANE_ID = PRIMARY_PANE_ID): void {
  const previous = workspace.activePaneId();
  workspace.setActivePane(paneId);
  syncMutationControls();
  updateStats();
  if (previous !== paneId) {
    showMatchCount();
    sync.syncVersionNoticeDisplay();
  }
}
field.addEventListener('focus', () => { activatePane(PRIMARY_PANE_ID); });
// Tab and Shift+Tab indent lines (ui/tab-indent.ts, #56).
const tabIndent = setupTabIndent({
  checkbox: document.querySelector<HTMLInputElement>('#tab-indent')!,
  prefsOrigin,
  canIndent: () => canMutatePrimary(),
});
const applyTabIndentFromStorage = tabIndent.applyFromStorage;
field.addEventListener('keydown', event => { tabIndent.handleKeydown(event, field, editor); });
// Enter keeps the line's indentation (#639).
editor.autoIndent = () => canMutatePrimary();
function updateStats(): void {
  count.textContent = formatDocumentStats(field.value);
  updateCaretPosition();
}
field.addEventListener('input', updateStats);
field.addEventListener('historychange', updateStats);
field.addEventListener('keyup', updateCaretPosition);
field.addEventListener('click', updateCaretPosition);
field.addEventListener('select', updateCaretPosition);
const typingSettings = setupTransliteration(enabled, editor, {
  preferenceSaved,
  prefsOrigin,
});
// The two searches in Documents take document language too (#632).
if (!liveLease) for (const id of ['#doc-search', '#shared-search']) typingSettings.follow(new Editor(document.querySelector<HTMLInputElement>(id)!));
document.querySelector<HTMLButtonElement>('#copy')!.addEventListener('click', async () => {
  const text = field.value;
  try { await navigator.clipboard.writeText(text); announceAction('Copied'); }
  catch {
    field.focus();
    field.select();
    announceAction('Copy unavailable. Text selected; use your device’s copy command.');
  }
});
document.querySelector<HTMLButtonElement>('#clear')!.addEventListener('click', async () => {
  if (!canMutatePrimary()) return;
  const started = workspace.captureCommandGeneration({ contentRevision: workspace.contentRevision() });
  const target = activeEditableSession();
  if (!target.field.value) return;
  const returnFocusField = target.field;
  if (await askConfirmChoice({ title: 'Clear text?', message: 'Clear the text? You can undo this action.', confirmLabel: 'Clear text', cancelLabel: 'Keep editing', returnFocus: accepted => accepted ? returnFocusField : document.querySelector<HTMLButtonElement>('#more-open')! })) {
    if (!('contentRevision' in started) || !contentCommandStillCurrent(started as CommandGeneration & { contentRevision: number }, liveCommandState())) {
      announceAction('Clear cancelled — the pane or text changed.');
      return;
    }
    if (!canMutatePrimary()) return;
    const current = activeEditableSession();
    if (current.paneId !== started.paneId) return;
    current.editor.clear();
    current.field.focus();
    announceAction('Cleared');
  }
});


const primarySearch: { field: HTMLTextAreaElement; editor: Editor } = { field, editor };
const { findInput, replaceInput, findEditor, replaceEditor, showMatchCount, resetOptions } = setupSearch(
  primarySearch,
  typingSettings.follow,
  {
    canMutate: canMutatePrimary,
    getFindTarget: () => primarySearch,
    matchSurfaces: [field],
  },
);
const { openFind } = setupFindGotoBars({
  field,
  editor,
  findInput,
  findEditor,
  showMatchCount,
  leaveFocusMode: () => {
    if (!document.body.classList.contains('focus-mode')) return;
    setFocusMode(false);
    syncMutationControls();
  },
  updateCaretPosition,
});


const resetRules = setupRules(typingSettings.editors, { prefsOrigin });

const draftTitle = document.querySelector<HTMLInputElement>('#draft-title')!;
const currentDocumentTitle = () => editorHostTitle(draftTitle.value, !!liveLease);
// The draft title follows the global transliteration mode and rules (#89).
const titleEditor = new Editor(draftTitle);
typingSettings.follow(titleEditor);
if (viewMode) titleEditor.setReadOnly(true);
const documentSearch = createDocumentSearch({
  find: findEditor, replace: replaceEditor, shown: () => state.active,
  canEdit: () => !ownershipReadOnly(),
  ignored: () => state.loadingDraft || state.suppressEditTracking || state.transferFrozen,
  changed: () => { scheduleSave(); autosaveToggle?.noteWritableSnapshot(); },
  refresh: showMatchCount,
});
/** Document-identity counter lives on the workspace as sessionGeneration (formerly viewGeneration). */
const saveIndicator = document.querySelector<HTMLElement>('#save-indicator')!;
const documentFormatSelect = document.querySelector<HTMLSelectElement>('#document-format')!;
const saveIndicatorLabel = saveIndicator.querySelector<HTMLElement>('.save-indicator-label')!;
for (const event of ['pointerenter', 'focus']) {
  saveIndicator.addEventListener(event, () => { delete saveIndicator.dataset.tooltipDismissed; });
}
registerEscapeLayer(saveIndicator, 40,
  () => { saveIndicator.dataset.tooltipDismissed = 'true'; },
  () => !saveIndicator.dataset.tooltipDismissed && saveIndicator.matches(':hover, :focus-visible'));
const formatLocked = (): boolean => field.disabled || viewMode || liveRemoteBlocked || state.editBlock !== '' || state.transferFrozen || state.transitioning;
/** Persistence state, independent of action feedback retained in the live status line. */
function updateSaveIndicator(): void {
  const clearButton = document.querySelector<HTMLButtonElement>('#clear-document-data');
  if (clearButton) clearButton.disabled = state.active.revision < 1 || autosaveControlBlocked() || field.disabled;
  const writing = mayWrite();
  const indicator = state.storageProblem || state.saveFailed ? 'failed'
    : state.deletedElsewhere ? 'unsaved'
    : quietReader() ? (!writing || !state.db ? 'unsaved' : 'saved')
    : state.editBlock ? (workspace.dirty() ? 'unsaved' : 'readonly')
    : !writing || !state.db ? 'unsaved' : workspace.dirty() ? 'saving' : 'saved';
  const label = { failed: 'Save failed', readonly: 'Read-only', unsaved: 'Not saved', saving: 'Saving…', saved: 'Saved' }[indicator];
  if (saveIndicatorLabel.textContent !== label) saveIndicatorLabel.textContent = label;
  if (saveIndicator.getAttribute('aria-label') !== label) saveIndicator.setAttribute('aria-label', label);
  saveIndicator.dataset.state = indicator;
  documentFormatSelect.value = documentFormat(state.active);
  documentFormatSelect.disabled = formatLocked();
  markdownView?.sync();
  markdownOffer?.sync();
}
// Viewers use their own key namespace so they never overwrite an editor's saved offsets.
// Window id scopes positions when multiple instances share one tab's sessionStorage (#175).
const writingPosition = setupWritingPosition(
  field,
  () => liveLease || state.loadingDraft || field.disabled || state.viewMissing || state.storageCleared || newPrivateDocument(state.active) ? undefined : state.active.id,
  writingPositionNamespace(windowId, viewMode),
);
/** Filled once the change-log writer exists; until then the journal treats the log as unprotected. */
let changeLogProtects = (): boolean => false;
let changeLogIdle = (): Promise<void> => Promise.resolve();
const recovery = createRecovery(state, statusLine, {
  viewMode, isolated: !!liveLease, autosave, mayWrite, field, draftTitle,
  search: () => documentSearch.values(),
  titleValue: currentDocumentTitle,
  anchor: status.parentElement!,
  postSignal: (type, documentId, revision) => { postSignal(type, documentId, revision); },
  refreshDrafts: () => refreshDrafts(),
  changeLogProtects: () => changeLogProtects(),
  changeLogIdle: () => changeLogIdle(),
  indexedDbUsable: () => !!state.db && !state.storageProblem,
});
const { ownerReady, journalEdit, renderRecovery } = recovery;

field.disabled = true;
findInput.disabled = true; replaceInput.disabled = true;
draftSelect.disabled = true;
draftTitle.disabled = true;
autosave.checked = true;
try { autosave.checked = documentAutosaveChecked(state.active); } catch { /* Keep editing available if preferences are blocked. */ }
if (privateSession) {
  try { privateSession.checked = privateSessionOn(); } catch { /* optional Settings control */ }
}
// A tab-scoped emergency snapshot is not the committed draft. It only bridges
// navigation/reload when the browser aborts an IndexedDB transaction on unload.
const PENDING_KEY = liveSeed ? 'typebridge.pendingLiveMirror.v1.' + liveSeed.draft.id : scopeSessionKey('typebridge.pendingDraft.v1', windowId);
function snapshot(): StoredDraft {
  return { ...state.active, ...documentSearch.snapshot(), text: field.value, title: currentDocumentTitle(), titleHistory: titleEditor.exportHistory(), history: editor.exportHistory(), updatedAt: Date.now() };
}
const reloadBackup = createReloadBackup({
  key: PENDING_KEY,
  snapshot,
  mayBackUp: () => !liveLease && !viewMode && workspace.dirty() && mayWrite() && !state.deleting,
  // Keep any conflict notice and the current risk; only replace the primary.
  // Trailing period stays; renderStatusBody joins risk with a space after it.
  onFailed: () => { setRiskStatus('Unsaved text could not be backed up for reload. Copy or export it.', 'failure'); },
});
const readPending = reloadBackup.read;
const clearPending = reloadBackup.clear;
function rememberActive(): void {
  if (viewMode || liveLease) return;
  const hidden = state.storageCleared || newPrivateDocument(state.active);
  if (hidden) {
    // A private revision-zero document is edited only here; no shared ownership is needed.
    if (state.ownership?.documentId === state.active.id && !saver.inFlight()) {
      const held = state.ownership; state.ownership = undefined;
      void held.release();
    }
    writingPosition.remove(state.active.id, false);
    if (reloadBackup.read()?.id === state.active.id) reloadBackup.remove();
    try {
      for (const item of listRecovery(localStorage)) {
        if (item.documentId === state.active.id) clearRecovery(localStorage, item);
      }
    } catch { /* Optional storage. */ }
    if (recovery.currentJournal()?.documentId === state.active.id) recovery.takeCurrentJournal();
  }
  try { if (hidden) clearActiveDraftId(); else setActiveDraftId(state.active.id); } catch { /* Selection is only a hint. */ }
  // Tell the #175 host so layout persistence can record this window's document id / title.
  if (embedded && window.parent !== window) {
    try {
      // Post the raw field value (may be empty while renaming). The host applies
      // the Untitled fallback for chrome metadata without clobbering in-progress edits.
      window.parent.postMessage({
        type: 'typebridge-active-draft',
        windowId,
        documentId: hidden ? '' : state.active.id,
        title: draftTitle.value,
      }, window.location.origin);
    } catch { /* Cross-origin parent — host will probe on unload. */ }
  }
}

/** #175 step 8: never reuse an existing Untitled document / Untitled document N name. */
function allocateNewDraft(text = ''): StoredDraft {
  const titles = state.drafts.map(draft => draft.title);
  titles.push(state.active.title, draftTitle.value.trim() || UNTITLED_TITLE);
  // Other host windows may hold unsaved Untitled titles not yet in IndexedDB.
  if (embedded && window.parent !== window) {
    try {
      titles.push(...(hostPageApi()?.__typebridgeOpenTitles?.(windowId ?? undefined) ?? []));
    } catch { /* Parent unavailable. */ }
  }
  return { ...newDraft(text, nextUntitledTitle(titles)), revision: 0 };
}

function openDocumentIdsElsewhere(): Set<string> {
  if (!embedded || window.parent === window) return new Set();
  try {
    // exceptWindowId already omits this window; keep ids open in *other* windows,
    // including the active document when it is duplicated (#175 step 8).
    const ids = hostPageApi()?.__typebridgeOpenDocumentIds?.(windowId ?? undefined) ?? [];
    return new Set(ids.filter(id => !!id));
  } catch {
    return new Set();
  }
}

function renderDrafts(): void {
  if (liveLease) return;
  const visibleBase = state.viewMissing || state.drafts.some(d => d.id === state.active.id) ? state.drafts : [state.active, ...state.drafts];
  const displayTitle = draftTitle.value.trim() || UNTITLED_TITLE;
  const elsewhere = openDocumentIdsElsewhere();
  const visible = visibleBase.filter(draft => {
    const isCurrent = draft.id === state.active.id;
    const title = isCurrent ? displayTitle : draft.title;
    const text = isCurrent ? field.value : draft.text;
    return draftMatchesQuery({
      title, text, query: docSearchQuery,
      name: draftListName({ title, text, format: documentFormat(isCurrent ? state.active : draft) }),
    });
  });
  const now = Date.now();
  const privateCurrent = state.storageCleared || newPrivateDocument(state.active);
  draftSelect.setRows(visible.map(draft => {
    const isCurrent = draft.id === state.active.id;
    const unsaved = isCurrent && workspace.dirty();
    const text = isCurrent ? field.value : draft.text;
    const format = documentFormat(isCurrent ? state.active : draft);
    const updatedAt = unsaved ? now : draft.updatedAt;
    return {
      id: draft.id,
      name: draftListName({ title: isCurrent ? displayTitle : draft.title, text, format }),
      preview: draftTextPreview(text, 120, format),
      edited: draftEditedLabel(updatedAt, now),
      editedTitle: Number.isFinite(updatedAt) && updatedAt > 0 ? new Date(updatedAt).toLocaleString() : '',
      current: isCurrent,
      badges: draftBadges({ unsaved, openElsewhere: elsewhere.has(draft.id), privateNotSaved: isCurrent && privateCurrent, localLiveMirror: draft.localLiveMirror }),
    };
  }));
  draftSelect.value = state.viewMissing ? '' : state.active.id;
}
async function refreshDrafts(): Promise<void> {
  if (liveLease) return;
  const delayMs = testKnob('__typebridgeDelayRefreshMs');
  if (typeof delayMs === 'number' && delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
  if (state.db) {
    state.drafts = await listStoredDrafts(state.db);
    writingPosition.prune(state.drafts.map(draft => draft.id));
  }
  renderDrafts();
  if (statusLine.message().draftListRefreshFailed) updateStatus({ draftListRefreshFailed: false });
}
function showDraft(options?: { restorePosition?: boolean }): void {
  clearDeletedElsewhere();
  // Callers decide post-load status; clearing through updateStatus keeps the DOM in sync.
  workspace.bumpSessionGeneration();
  workspace.setDocumentId(state.active.id);
  clearVersionNotice();
  clearNotices();
  state.loadingDraft = true;
  try {
    editor.load(state.active.text);
    if (!viewMode) editor.restoreHistory(state.active.history);
    if (liveLease) { titleEditor.load(state.active.title); titleEditor.restoreHistory(state.active.titleHistory); }
    else restoreDocumentTitle(titleEditor, state.active, UNTITLED_TITLE);
    documentSearch.restore(state.active);
    syncTitleTooltip();
    workspace.setDirty(false);
    state.saveFailed = false; // The editor no longer holds the unsaved text.
  } finally { state.loadingDraft = false; }
  // Per-document Autosave mirrors the shown document (and global session) (#257).
  autosaveToggle?.syncFromDocument();
  syncAutosaveControl();
  if (options?.restorePosition !== false) writingPosition.restore(state.active.id);
  renderDrafts();
  updateStats();
  updateSaveIndicator();
  rememberActive();
}
const ownershipNotice = document.querySelector<HTMLElement>('#ownership-notice')!;
const editHereBar = document.querySelector<HTMLElement>('#edit-here-bar')!;
const editHereWarning = document.querySelector<HTMLElement>('#edit-here-warning')!;
const editHereButton = document.querySelector<HTMLButtonElement>('#edit-here')!;
let focusHandoff: FocusHandoffController | undefined;
let sharedReuse: ReturnType<typeof installEditorSharedReuse> | undefined;
const { applyTitleEdit, applyHeldTitleOps, setTitle, commitTitle } = createTitleEditing({
  viewMode, draftTitle, titleEditor,
  syncTitleTooltip: () => { syncTitleTooltip(); },
  rememberActive: () => { rememberActive(); },
  scheduleTitleSave: () => { scheduleSave(true); },
});
const heldEdits = createHeldEdits(state, statusLine, {
  captureSearchCommand: () => { const value = documentSearch.capture(); return () => documentSearch.apply(value); },
  draftTitle, applyHeldTitleOps,
  quietReader: () => quietReader(),
  readOnlyNow: () => readOnlyNow(),
  focusHandoff: () => focusHandoff,
});
const { onEditableHere } = heldEdits;
const editAccess = createEditAccess(state, statusLine, {
  viewMode, rendered: () => renderedMode, externalReadOnly: () => liveRemoteBlocked, instanceId, webLocks, workspace, editor, titleEditor, searchEditors: [findEditor, replaceEditor], ownershipNotice, undo, redo, autosave,
  mayWrite, writingPosition, quietReader,
  syncHistory: () => { syncHistory(); },
  syncMutationControls: () => { syncMutationControls(); },
  updateSaveIndicator: () => { updateSaveIndicator(); },
  // Re-owning must mirror the document flag, not re-apply the global session announce (#257).
  syncAutosaveCheckboxFromStorage: () => { autosaveToggle?.syncFromDocument(); syncAutosaveControl(); },
  onOwned: documentId => { void salvageOnOwn(documentId); },
  showDraft: () => { showDraft(); },
  cancelSave: () => { saver.cancel(); },
  saveSoon: () => { saver.saveSoon(); },
});
const {
  applyEditAccess, acquireFor, freezeEditorsForTransition, unfreezeEditorsAfterTransition, installOwnership,
  takeOwnership, loseOwnership, beginParkFreeze, finishParkRelease, discardParkedHandoffText,
  recoverParkedHandoffOwnership,
} = editAccess;
const takeover = createTakeover(state, {
  viewMode, field, draftTitle, editor, workspace, autosave, mayWrite, privateMarker, writingPosition, editHereBar, editHereWarning, editAccess,
  searchOwned: intent => documentSearch.owned(intent),
  captureFields: () => ({ format: state.active.format, ...documentSearch.capture(), titleHistory: titleEditor.exportHistory() }),
  restoreFields: () => {
    restoreDocumentTitle(titleEditor, state.active, UNTITLED_TITLE);
    documentSearch.restore(state.active, true);
  },
  focusHandoff: () => focusHandoff,
  showDraft: () => { showDraft(); },
  syncTitleTooltip: () => { syncTitleTooltip(); },
  updateSaveIndicator: () => { updateSaveIndicator(); },
  saveSoon: () => { saver.saveSoon(); },
  onEditableHere: () => { onEditableHere(); },
  rereadDisplayed: () => rereadDisplayed(),
  markDeletedElsewhere: () => { markDeletedElsewhere(); },
});
const { captureHandoffSnapshot, hideEditHereBar, showEditHereBar, takeOverFromHandoff, retryOwnership } = takeover;
/** Read-only pane B retries ownership when focused or the tab becomes visible again. */
// Change log for crash recovery (#37 R2c): one small record per edit while Autosave is on.
const changeWriter = createChangeWriter({
  mayRecord: () => !viewMode && mayWrite() && !state.suppressEditTracking && !state.loadingDraft,
  shown: () => ({ id: state.active.id, generation: workspace.sessionGeneration() }),
  fields: () => ({ format: state.active.format, text: field.value, title: currentDocumentTitle(), ...documentSearch.values() }),
  append: async record => {
    if (!state.db || state.ownership?.documentId !== record.documentId) throw new Error('Not editing this document');
    const delayMs = testKnob('__typebridgeDelayChangeAppendMs');
    if (typeof delayMs === 'number' && delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    await appendChange(state.db, record, await state.ownership.writeFence());
  },
  newRunId: () => crypto.randomUUID(),
});
changeLogProtects = () => changeWriter.protects();
changeLogIdle = () => changeWriter.idle();
// When the change log stops covering the latest edit (failed append or failed held save), journal now.
changeWriter.onUnprotected(() => { journalEdit(); });
/** A crashed window's unsaved text was kept as a copy (#37 R2c): list it and say so. */
async function announceRecovered(copy: StoredDraft, sourceId: string): Promise<void> {
  postSignal('saved', copy.id, copy.revision);
  // The localStorage journal may hold the same text and title: drop only an entry the copy exactly matches.
  try {
    for (const item of listRecovery(localStorage)) {
      if (item.documentId === sourceId && sameFields({ ...item, title: item.title + ' (recovered)' }, copy)) clearRecovery(localStorage, item);
    }
    void renderRecovery();
  } catch { /* Storage blocked: the journal panel stays as it was. */ }
  try { await refreshDrafts(); } catch { /* The copy is stored; the list catches up on focus. */ }
  statusLine.announceAction(`Recovered unsaved text from an earlier session as “${copy.title}” in Documents. Your current document was kept.`);
}
/** On starting to edit a document, keep what a crashed window typed into it as a copy. */
async function salvageOnOwn(documentId: string): Promise<void> {
  if (liveLease || viewMode || !state.db) return;
  const ownership = state.ownership;
  if (!ownership || ownership.documentId !== documentId) return;
  try {
    if (!await getStoredDraft(state.db, documentId)) return;
    const shownTitle = draftTitle.value.trim() || UNTITLED_TITLE;
    const copy = await salvageChanges(state.db, documentId, await ownership.writeFence(), crypto.randomUUID(), changeWriter.runOf(documentId), Date.now(), { format: state.active.format, text: field.value, title: shownTitle, ...documentSearch.values() });
    if (copy) await announceRecovered(copy, documentId);
  } catch { /* Ownership moved on or storage failed: the records stay for the next owner. */ }
}
// Older texts of saved documents (#37): at most one per 30 minutes, none while private.
const versions = createVersionKeeper({ database: () => state.db, allowed: () => mayWrite() && keepHistory() });
const saver = createSaver(state, statusLine, {
  viewMode, mayWrite, draftTitle, titleValue: currentDocumentTitle, workspace, writingPosition,
  onSettled: result => liveSession?.noteLocalSave(result),
  snapshot: () => snapshot(),
  currentJournal: () => recovery.currentJournal(),
  suppressEditTracking: () => state.suppressEditTracking,
  readOnlyNow: ownershipReadOnly,
  preparePendingClear: saved => reloadBackup.prepareClear(saved),
  clearVersionNotice: () => { clearVersionNotice(); },
  postSignal: (type, documentId, revision) => { postSignal(type, documentId, revision); },
  journalEdit: () => { journalEdit(); },
  changes: changeWriter,
  keepVersion: (documentId, replaced) => { void versions.afterSave(documentId, replaced); },
  onRecovered: (copy, sourceId) => { void announceRecovered(copy, sourceId); },
  rememberActive: () => { rememberActive(); },
  updateSaveIndicator: () => { updateSaveIndicator(); },
  syncTitleTooltip: () => { syncTitleTooltip(); },
  takeOwnership: documentId => takeOwnership(documentId),
  loseOwnership: () => { loseOwnership(); },
  refreshDrafts: () => refreshDrafts(),
  renderDrafts: () => { renderDrafts(); },
});
const { persist, scheduleSave } = saver;
field.addEventListener('input', () => {
  // scheduleSave bumps contentRevision first; cache after so the session last-save freeze
  // matches the post-edit revision (#260 / #262).
  scheduleSave();
  autosaveToggle?.noteWritableSnapshot();
});
field.addEventListener('historychange', () => {
  scheduleSave();
  autosaveToggle?.noteWritableSnapshot();
});
draftTitle.addEventListener('focus', () => {
  activatePane(PRIMARY_PANE_ID);
});
function syncTitleTooltip(): void {
  // Ellipsis may clip the field; the value and tooltip keep the full title (#156).
  draftTitle.title = draftTitle.value.trim() || UNTITLED_TITLE;
}
syncTitleTooltip();
draftTitle.addEventListener('input', () => {
  syncTitleTooltip();
  rememberActive();
  scheduleSave(true);
  autosaveToggle?.noteWritableSnapshot();
});
for (const event of ['historychange', 'compositionend']) draftTitle.addEventListener(event, () => {
  scheduleSave(true); autosaveToggle?.noteWritableSnapshot();
});
autosaveToggle = createAutosaveToggle(state, statusLine, {
  autosave, privateMarker, workspace, viewMode, embedded,
  // Boot still needs its prior hint; its explicit rememberActive runs after selection.
  syncIdentity: () => { if (!field.disabled) rememberActive(); },
  documentCleared: id => {
    try { clearDocumentMetadata(localStorage, id); clearDocumentMetadata(sessionStorage, id); }
    catch {
      announceAction('Saved data was deleted, but some view metadata could not be cleared.', { kind: 'failure' });
      notifyStorageClear(id, true); return;
    }
    notifyStorageClear(id);
  },
  transferFrozen: () => state.transferFrozen,
  controlBlocked: () => autosaveControlBlocked(),
  journalEdit: () => { journalEdit(); },
  persist: () => persist(),
  persistLastBeforePrivate: (frozen, frozenContentRevision, options) =>
    saver.persistLastBeforePrivate(frozen, frozenContentRevision, options),
  snapshot: () => snapshot(),
  changeLogProtects: () => changeLogProtects(),
  saver,
  abandonChangeRun: () => { changeWriter.abandon(); },
  refreshDrafts: () => refreshDrafts(),
  renderDrafts: () => { renderDrafts(); },
  loseOwnership: () => { loseOwnership(); },
  postSignal: (type, documentId, revision) => { postSignal(type, documentId, revision); },
  clearDocumentBackups: documentId => {
    let linksCleared = true;
    try { clearCreatedShortLinkText(localStorage, documentId); } catch { linksCleared = false; }
    try {
      const pending = reloadBackup.read();
      if (pending?.id === documentId) reloadBackup.remove();
    } catch { /* Optional backup. */ }
    try {
      for (const item of listRecovery(localStorage)) {
        if (item.documentId === documentId) clearRecovery(localStorage, item);
      }
      void renderRecovery();
    } catch { /* Storage blocked. */ }
    const current = recovery.currentJournal();
    if (current?.documentId === documentId) {
      try { clearRecovery(localStorage, current); } catch { /* Optional. */ }
      recovery.takeCurrentJournal();
    }
    return linksCleared;
  },
  syncAutosaveControl: () => { syncAutosaveControl(); },
});
const applyDocumentAutosave = autosaveToggle.applyDocumentChange;
const syncAutosaveCheckboxFromStorage = autosaveToggle.syncFromStorage;
autosave.addEventListener('change', () => {
  if (liveLease) return;
  void applyDocumentAutosave(autosave.checked);
});
privateSession?.addEventListener('change', () => {
  if (liveLease) return;
  const on = privateSession.checked;
  try {
    setPrivateSessionOn(on);
    preferenceSaved('private session', true);
  } catch {
    try { privateSession.checked = privateSessionOn(); } catch { privateSession.checked = !on; }
    preferenceSaved('private session', false);
    return;
  }
  void autosaveToggle?.applySessionChange(on);
  notifyPrefsChanged({ name: 'autosave', origin: prefsOrigin });
});
/** Explicit discard: drop the journal and every change-log record for this document (#37 R2c 2d-2 / #254). */
async function discardUnsavedRecovery(stillCurrent: () => boolean = () => true): Promise<void> {
  // E2E: widen the post-confirm window so typing during cleanup can be asserted (#254).
  const delayMs = testKnob('__typebridgeDelayDiscardMs');
  if (typeof delayMs === 'number' && delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
  if (!stillCurrent()) return;
  const discardedJournal = recovery.takeCurrentJournal();
  if (discardedJournal) {
    try { clearRecovery(localStorage, discardedJournal); } catch { /* Optional backup. */ }
  }
  const documentId = state.active.id;
  changeWriter.abandon();
  // Drain after abandon so a late append rejection cannot recreate a journal (#254 Codex P2).
  try { await saver.drainChanges(); } catch { /* Leaving anyway. */ }
  if (!stillCurrent()) return;
  const lateJournal = recovery.takeCurrentJournal();
  if (lateJournal) {
    try { clearRecovery(localStorage, lateJournal); } catch { /* Optional backup. */ }
  }
  // Only clear under a live fence for this document: never wipe another owner's log (#254 Codex P1).
  // Ownership-loss salvage into a copy is intentional when another window already took over
  // (maintainer: leave as-is on #254; possible follow-up).
  const ownership = state.ownership;
  if (!state.db || !ownership || ownership.documentId !== documentId) return;
  try {
    const fence = await ownership.writeFence();
    if (!stillCurrent()) return;
    await clearDocumentChanges(state.db, documentId, fence);
  } catch { /* Leaving anyway; a later owner may still see records if the clear failed. */ }
}
const documents = createDocumentActions(state, statusLine, {
  viewMode, autosave, mayWrite, workspace, writingPosition, saver,
  persist: () => persist(),
  autosaveGate: () => autosaveToggle?.gate(),
  focusHandoff: () => focusHandoff,
  clearHeldEdits: () => { heldEdits.clear(); },
  readOnlyNow: () => readOnlyNow(),
  freezeEditorsForTransition: () => { freezeEditorsForTransition(); },
  unfreezeEditorsAfterTransition: () => { unfreezeEditorsAfterTransition(); },
  syncAutosaveControl: () => { syncAutosaveControl(); },
  allocateNewDraft: () => allocateNewDraft(),
  acquireFor: documentId => acquireFor(documentId),
  installOwnership: access => { installOwnership(access); },
  loseOwnership: () => { loseOwnership(); },
  rememberActive: () => { rememberActive(); },
  showDraft: () => { showDraft(); },
  renderDrafts: () => { renderDrafts(); },
  refreshDrafts: () => refreshDrafts(),
  openDocumentIdsElsewhere: () => openDocumentIdsElsewhere(),
  postSignal: (type, documentId, revision) => { postSignal(type, documentId, revision); },
  discardUnsavedRecovery: () => discardUnsavedRecovery(),
});
const switchDraft: typeof documents.switchDraft = (...args) => liveLease ? Promise.resolve({ opened: false, conflict: false }) : documents.switchDraft(...args);
document.querySelector<HTMLButtonElement>('#new-draft')!.addEventListener('click', () => { void switchDraft(); });
draftSelect.onChange(id => {
  if (liveLease) return;
  const keyboard = draftSelect.pickSource === 'keyboard';
  void Promise.resolve(viewMode ? viewer.open(id) : switchDraft(id)).finally(() => {
    // A keyboard pick returns focus to ▾ as the panel closes (a task after this change);
    // once the document is open, continue in its text when it is shown (#459).
    if (keyboard) {
      setTimeout(() => {
        if (document.activeElement === document.querySelector('#doc-menu-open') && !field.disabled && field.getClientRects().length) {
          field.focus({ preventScroll: true });
        }
      }, 0);
    }
  });
});
draftTitle.addEventListener('blur', () => { heldEdits.selectTitleWhenEditable(false); });
// Documents → Rename…: in a host window the title lives in the window's title bar.
document.querySelector<HTMLButtonElement>('#rename-draft')!.addEventListener('click', () => {
  if (liveLease || viewMode) return;
  if (embedded && windowId && window.parent !== window) {
    try {
      const host = hostPageApi();
      if (host?.__typebridgeHostRename) { host.__typebridgeHostRename(windowId); return; }
    } catch { /* Cross-origin parent is out of scope. */ }
  }
  draftTitle.focus();
  draftTitle.select();
  // If editing must move here first, the takeover reloads the title: select it again then.
  heldEdits.selectTitleWhenEditable(draftTitle.readOnly);
  editorWindowApi(window)?.__typebridgeRequestEdit?.();
});
document.querySelector<HTMLButtonElement>('#delete-draft')!.addEventListener('click', () => { if (!liveLease) void documents.deleteActive(); });
const recoveryNotice = document.createElement('div');
recoveryNotice.setAttribute('role', 'alert');
recoveryNotice.hidden = true;
status.parentElement?.before(recoveryNotice);
function handleDatabaseUpgrade(cleared = false): void {
  if (cleared) { handleStorageClear(); return; }
  // Invalidate in-flight acquires, then free any installed Web Lock so an upgraded tab can own.
  state.storageGeneration++;
  const previous = state.ownership;
  state.ownership = undefined;
  saver.cancel();
  void previous?.release();
  state.db = undefined;
  state.storageProblem = 'Storage was upgraded in another tab. Copy or export unsaved text, then reload.';
  liveSession?.visibilityChanged();
  recoveryNotice.hidden = false;
  recoveryNotice.textContent = state.storageProblem;
  // IndexedDB is gone: fall back to the localStorage journal with the current text and title (#37 R2c 2d-2).
  journalEdit();
  // A later upgrade must not erase an earlier conflict-copy notice (#66).
  setRiskStatus('', 'failure');
  applyEditAccess();
  syncMutationControls();
}



/** Restore a pane-B reload snapshot after the primary session is live. */

const viewer = createViewerMode(state, {
  field, draftTitle, draftSelect, editor, workspace, saveIndicator, autosave,
  windowId: windowId ?? undefined,
  requestedViewId,
  writingPosition,
  syncTitleTooltip: () => { syncTitleTooltip(); },
  showDraft: options => { showDraft(options); },
  renderDrafts: () => { renderDrafts(); },
  refreshDrafts: () => refreshDrafts(),
  updateStats: () => { updateStats(); },
  setSaveStatus: (text, kind) => { setSaveStatus(text, kind); },
  restoreFocusMode: () => { restoreFocusMode(); },
  finishInitialization: () => { findInput.disabled = false; replaceInput.disabled = false; finishInitialization(); },
  onDatabaseUpgrade: cleared => { handleDatabaseUpgrade(cleared); },
  clearSearch: () => documentSearch.restore(state.active, true),
});
const sync = createDocumentSync(state, statusLine, {
  captureFields: () => ({ format: state.active.format, ...documentSearch.capture(), titleHistory: titleEditor.exportHistory() }),
  viewMode, isolated: !!liveLease, field, draftTitle, editor, workspace, mayWrite, writingPosition, saver, viewer,
  focusHandoff: () => focusHandoff,
  hideEditHereBar: () => { hideEditHereBar(); },
  applyEditAccess: () => { applyEditAccess(); },
  deletedBar: () => deletedBarElement(),
  allocateNewDraft: text => allocateNewDraft(text),
  acquireFor: documentId => acquireFor(documentId),
  showDraft: () => { showDraft(); },
  installOwnership: access => { installOwnership(access); },
  rememberActive: () => { rememberActive(); },
  drainDeletedInput: () => { drainDeletedInput?.(); },
  refreshDrafts: () => refreshDrafts(),
  persist: () => persist(),
  quietReader: () => quietReader(),
  retryOwnership: () => { retryOwnership(); },
  ownershipRetryPending: () => takeover.ownershipRetryPending(),
  rereadAfterOwnershipRetry: () => { takeover.rereadAfterOwnershipRetry(); },
});
const {
  postSignal, markDeletedElsewhere, clearDeletedElsewhere, keepDeletedAsNew, clearVersionNotice,
  finishInitialization, rereadDisplayed, reconcileSignals,
} = sync;

if (!viewMode && !liveLease) {
  focusHandoff = installFocusHandoff({
    field,
    windowId,
    instanceId,
    getDocumentId: () => state.active.id,
    isViewMode: () => viewMode,
    isOwner: () => !!state.ownership && state.editBlock === '',
    editBlock: () => state.editBlock,
    isComposing: () => [editor, titleEditor, findEditor, replaceEditor].some(input => input.composing),
    isTransitioning: () => state.transitioning || state.deleting || state.transferFrozen || takeover.ownershipRetryPending(),
    isSaving: () => !!saver.inFlight(),
    saveSettled: async () => { await saver.inFlight(); },
    saveFailed: () => state.saveFailed,
    isDirty: () => workspace.dirty(),
    autosaveOn: () => mayWrite(),
    confirmDiscardDirtyForHandoff: async () => {
      const discarded = await discardForHandoff(state, workspace, {
        confirm: () => askConfirmChoice({
          title: 'Discard unsaved changes?',
          message: state.editBlock
            ? 'Another window is editing this document, so this window cannot save these changes. Copy or export them first to keep them. Taking over editing replaces them with the other window’s text (or the last saved copy).'
            : 'Copy or export unsaved changes first to keep them. Taking over editing replaces them with the other window’s text (or the last saved copy).',
          confirmLabel: 'Discard changes', cancelLabel: 'Keep editing', returnFocus: field,
        }),
        discardRecovery: discardUnsavedRecovery,
        restoreRecovery: journalEdit,
        applyDraft: fresh => {
          writingPosition.save(); state.active = fresh; showDraft(); workspace.setDirty(false);
        },
        announceCancelled: () => statusLine.announceAction('Discard cancelled — the document changed while the dialog was open.'),
      });
      if (discarded) { applyEditAccess(); showSaveState(); }
      return discarded;
    },
    flushSave: async () => { await persist(); },
    captureSnapshot: captureHandoffSnapshot,
    beginParkFreeze,
    finishParkRelease,
    discardParkedText: discardParkedHandoffText,
    recoverParkedOwnership: recoverParkedHandoffOwnership,
    takeOver: takeOverFromHandoff,
    announce: text => { heldEdits.onHandoffAnnouncement(text); },
    showEditHere: showEditHereBar,
    hideEditHere: hideEditHereBar,
  });
  const { requestEditHere, bufferTitleEdit } = heldEdits;
  heldEdits.installTitleListeners();
  // Host title bar (#175 step 8) edits this window's title: let it start a takeover too,
  // and hold what was typed there the same way.
  exposeEditorWindowApi({
    __typebridgeStoredDocumentId: () => field.disabled ? undefined : state.storageCleared || newPrivateDocument(state.active) ? '' : state.active.id,
    __typebridgeRequestEdit: requestEditHere,
    __typebridgeBufferTitleEdit: (op, start, end) => {
      // Deleted elsewhere: typing in the title keeps the text as a new document, then applies.
      if (state.deletedElsewhere) {
        deletedInput.holdTitleOp(op, start, end, true);
        deletedInput.keepThenApply();
        return true;
      }
      return bufferTitleEdit(op, start, end, true);
    },
  });

  // Deleted elsewhere (#175 follow-up): Keep as new document or Close (view/deleted-input.ts).
  const deletedInput = setupDeletedInput(state, {
    field, draftTitle, applyHeldTitleOps,
    isKeepingDeleted: () => sync.isKeepingDeleted(),
    keepDeletedAsNew: () => keepDeletedAsNew(),
    switchDraft: id => switchDraft(id),
  });
  drainDeletedInput = deletedInput.drain;
  heldEdits.installControlReplay();
  editHereButton.addEventListener('click', () => { takeover.editHere(); });
}
// Without BroadcastChannel, focus/visibility reread is the baseline; a slow poll only runs for a visible viewer.
if (!liveLease && viewMode && !sync.hasChannel) setInterval(reconcileSignals, SIGNAL_POLL_INTERVAL_MS);
if (!liveLease) void (viewMode ? viewer.initialize() : initializeDrafts(state, statusLine, {
  noteWritableSnapshot: () => autosaveToggle?.noteWritableSnapshot(),
  embedded,
  windowId: windowId ?? undefined,
  mayWrite, field, draftSelect, draftTitle, workspace, writingPosition, ownerReady,
  onDatabaseUpgrade: cleared => { handleDatabaseUpgrade(cleared); },
  readPending: () => readPending(),
  clearPending: saved => { clearPending(saved); },
  allocateNewDraft: () => allocateNewDraft(),
  acquireFor: documentId => acquireFor(documentId),
  installOwnership: access => { installOwnership(access); },
  applyEditAccess: () => { applyEditAccess(); },
  rememberActive: () => { rememberActive(); },
  showDraft: options => { showDraft(options); },
  renderDrafts: () => { renderDrafts(); },
  updateStats: () => { updateStats(); },
  persist: () => persist(),
  restoreFocusMode: () => { restoreFocusMode(); },
  renderRecovery: () => renderRecovery(),
  finishInitialization: () => { findInput.disabled = false; replaceInput.disabled = false; finishInitialization(); },
}));

if (!liveLease) setupComparisonOpen({
  embedded,
  isBusy: () => viewMode || field.disabled || state.transitioning || state.deleting,
  hasStorage: () => !!state.db,
  activeDocument: () => ({ id: state.active.id, revision: state.active.revision }),
  isDirty: () => workspace.dirty(),
  announce: announceAction,
});

const composingNow = (): boolean => [editor, titleEditor, findEditor, replaceEditor].some(input => input.composing);
markdownView = setupMarkdownView({
  key: scopeSessionKey('typebridge.documentView.v1', windowId),
  ...(liveSeed ? { memoryView: liveSeed.mode === 'view' ? 'rendered' as const : 'edit' as const } : {}),
  inputAccess: () => {
    if (liveLease) return { db: undefined, draft: state.active, public: false, canEditInputs: renderedMode && liveLease.active() };
    let allowed = false;
    try { allowed = localStorage.getItem(AUTOSAVE_PREF_KEY) !== 'off' && mayWrite(); } catch { /* Failed preference proof denies inputs. */ }
    return { db: state.storageCleared ? undefined : state.db, draft: state.active, public: allowed,
      canEditInputs: renderedMode && !state.storageCleared && !state.deletedElsewhere && !state.viewMissing };
  },
  shown: () => state.active, text: () => field.value,
  revealSelection: () => editor.revealSelection(),
  createChecker: createEditDiagnostics,
  sourceGutter: setupSourceGutter(field, scopeSessionKey('typebridge.editor.lineNumbers.v1', windowId)),
  canChangeView: () => !composingNow(),
  changedView: rendered => {
    if (renderedMode === rendered) return;
    renderedMode = rendered;
    applyEditAccess();
    // Recompute the session's gate synchronously on leaving Rendered too.
    liveSession?.visibilityChanged();
  },
});
function changeFormat(format: DocumentFormat): void {
  if (format === documentFormat(state.active)) return;
  if (format === 'plain') markdownView?.edit();
  state.active.format = format;
  // Whoever has changed the format knows where Preview is.
  markdownOffer?.answered();
  scheduleSave();
  autosaveToggle?.noteWritableSnapshot();
  markdownView?.sync();
}
documentFormatSelect.addEventListener('change', () => {
  if (formatLocked() || composingNow()) {
    documentFormatSelect.value = documentFormat(state.active); return;
  }
  changeFormat(documentFormat({ format: documentFormatSelect.value }));
});
if (!liveLease && !viewMode) markdownOffer = setupMarkdownOffer({
  field, shown: () => state.active,
  canChangeFormat: () => !formatLocked(), composing: composingNow, mayRemember: mayWrite,
  accept: () => { changeFormat('markdown'); markdownView?.preview(); },
  revealSelection: () => editor.revealSelection(),
});

/** A new saved document with this content, then opened here (Import and templates). */
async function createDocumentFrom({ title, text, format }: { title: string; text: string; format?: DocumentFormat }): Promise<{ opened: boolean; conflict: boolean; id: string }> {
  if (liveLease) throw new Error('Close Live Share first');
  const created = { ...newDraft(text), title, format };
  // Save even when autosave is off: importing or choosing a template is an explicit save action.
  if (!state.db) throw new Error('browser storage cannot be used');
  const result = await commitOrCreateConflictCopy(state.db, created, 0, crypto.randomUUID());
  postSignal('saved', result.draft.id, result.draft.revision);
  return { ...(await switchDraft(result.draft.id)), id: result.draft.id };
}

if (!liveLease) setupExportImport({
  exportSurface: () => ({
    title: draftTitle.value.trim() || UNTITLED_TITLE,
    text: field.value, format: state.active.format,
  }),
  currentValues: () => ({ inputs: markdownView?.captureInputs(), quiz: markdownView?.captureQuiz(), previewOpen: markdownView?.previewOpen() }),
  announce: announceAction,
  isViewMode: () => viewMode,
  confirmImport: () => askConfirmChoice({ title: 'Import document?', message: 'Import as a new document? Your current document will be kept.', confirmLabel: 'Import document', cancelLabel: 'Cancel import', returnFocus: document.querySelector<HTMLButtonElement>('#doc-menu-open')! }),
  importDocument: createDocumentFrom,
});
// Documents → From template or example… (#390, #568): it becomes a new document, like Import, open for editing.
document.querySelector<HTMLButtonElement>('#new-from-template')!.addEventListener('click', () => {
  if (liveLease || viewMode) return;
  void chooseTemplate(document.querySelector<HTMLButtonElement>('#doc-menu-open')).then(async template => {
    if (!template) return;
    let text: string;
    // Examples' text is loaded when chosen (#597): say so while that takes.
    if (typeof template.text !== 'string') announceAction(`Loading “${template.title}”…`, { keepConflict: true });
    try {
      text = typeof template.text === 'string' ? template.text : await template.text();
    } catch {
      announceAction(`Could not load “${template.title}”. Check your connection and try again.`, { kind: 'failure' });
      return;
    }
    try {
      const switched = await createDocumentFrom({ title: template.title, text, format: template.format });
      // The copy is there to be changed, also when this window was showing Preview.
      if (switched.opened) markdownView?.edit();
      // Like Import: always confirm, and keep a conflict notice the switch flush created.
      announceAction(
        switched.opened ? `New document “${template.title}”.` : `“${template.title}” was saved in Documents; current text was kept.`,
        { keepConflict: switched.conflict },
      );
    } catch {
      announceAction('Could not create the document: browser storage cannot be used.');
    }
  });
});
// Documents → History… (#37): an older version opens as a new document, like Import.
if (!liveLease) setupHistoryDialog({
  database: () => state.db,
  shown: () => ({ id: state.active.id, title: draftTitle.value.trim() || UNTITLED_TITLE, text: field.value, format: documentFormat(state.active), private: privateNow(state.active) }),
  isViewMode: () => viewMode,
  createDocument: createDocumentFrom,
  announce: announceAction,
  returnFocus: () => document.querySelector<HTMLButtonElement>('#doc-menu-open')!,
});
// Share document: the shown title and text, like Export. Documents no longer repeats it (#459).
document.querySelector<HTMLButtonElement>('#share-open')!.addEventListener('click', event => {
  if (liveLease) return;
  const opener = event.currentTarget as HTMLElement;
  const stopFollowing: Array<() => void> = [];
  const documentId = state.active.id;
  void openShareDialog({
    followTyping: input => { stopFollowing.push(typingSettings.follow(new Editor(input))); },
    typingControl: () => {
      const row = document.createElement('div');
      const button = document.createElement('button');
      button.type = 'button'; button.id = 'share-typing-mode';
      const status = document.createElement('span');
      status.className = 'visually-hidden'; status.setAttribute('role', 'status');
      stopFollowing.push(bindTypingModeControl(enabled, button, status));
      row.append(button, status);
      return row;
    },
    surface: () => ({
    title: draftTitle.value.trim() || UNTITLED_TITLE,
    text: field.value, format: state.active.format,
    inputs: markdownView?.captureInputs(),
    quiz: markdownView?.captureQuiz(),
    previewOpen: markdownView?.previewOpen(),
  }),
    base: () => new URL('/', location.href).toString(),
    returnFocus: () => opener,
    explainMissingInputs: true,
    // Another document may be open here by the time an upload ends; then only Delete stays available.
    keepShortLink: () => (state.active.id === documentId && mayWrite() && !state.viewMissing && !state.deletedElsewhere ? { documentId } : undefined),
    // The account lives on the page that owns Settings, like Save to account (#435).
    shortLinkAccount: () => (embedded ? hostPageApi() : (window as HostWindow))?.__typebridgeShortLinkAccount?.() ?? null,
  }).finally(() => { for (const stop of stopFollowing) stop(); });
});
// Documents → Save to account / Open from account… (#435): only in builds with accounts. The
// account lives on the page that owns Settings: the host page, or this one when it stands alone.
if (!liveLease && import.meta.env.VITE_ACCOUNT_API && import.meta.env.VITE_ACCOUNT_SIGN_IN && !viewMode) {
  void import('./ui/account-documents').then(({ setupAccountDocuments }) => setupAccountDocuments({
    api: () => (embedded ? hostPageApi() : (window as HostWindow))?.__typebridgeAccountDocuments?.() ?? null,
    liveShare: import.meta.env.VITE_LIVE_SHARE === '1' ? {
      enabled: () => (embedded ? hostPageApi() : (window as HostWindow))?.__typebridgeLiveShare?.()?.enabled() === true,
      manage: (selection, opener) => (embedded ? hostPageApi() : (window as HostWindow))?.__typebridgeLiveShare?.()?.manage(selection, opener, async (content, signal) => {
        if (signal.aborted) return false;
        const result = await createDocumentFrom(content);
        return !signal.aborted && result.opened && !result.conflict;
      }) ?? Promise.resolve(false),
    } : undefined,
    current: () => {
      const localId = state.loadingDraft || field.disabled || state.viewMissing || state.storageCleared ? undefined : state.active.id;
      return localId ? { localId, content: { title: draftTitle.value.trim() || UNTITLED_TITLE, text: field.value, format: state.active.format === 'markdown' ? 'markdown' : 'plain' } } : undefined;
    },
    createDocument: createDocumentFrom,
    openAccountSettings: opener => {
      if (embedded) hostPageApi()?.__typebridgeOpenSettings?.({ focus: 'settings-account-title' });
      else {
        const target = document.getElementById('settings-account-title');
        if (target) openSettingsTo(target, opener);
      }
    },
    announce: announceAction,
    returnFocus: () => document.querySelector<HTMLButtonElement>('#doc-menu-open')!,
  }));
}
const leaveGuards = createLeaveGuards(state, {
  viewMode, field, autosave, mayWrite, workspace, saver, reloadBackup, recovery,
  persist: () => persist(),
  snapshot: () => snapshot(),
  freezeForDiscard: () => { freezeEditorsForTransition(); },
  unfreezeAfterDiscard: () => { unfreezeEditorsAfterTransition(); },
  discardUnsavedRecovery: () => discardUnsavedRecovery(),
});
const { prepareUpdateReload, reloadAfterUpdate } = leaveGuards;
updateStats();

if (!embedded && !liveLease) {
  setupResetSettings({ actions: [
    ['appearance', appearanceSettings.reset], ['window layout', windowLayoutSettings.reset],
    ['typing mode/shortcut', typingSettings.reset], ['custom rules', resetRules], ['Find options', resetOptions],
    ['Tab indents', tabIndent.reset], ['editor layout', resetLayout],
  ], announce: announceAction });
}

function applyPrivateSessionFromStorage(): void {
  sharedReuse?.invalidate();
  let sessionOn: boolean;
  try { sessionOn = privateSessionOn(); }
  catch { return; }
  if (privateSession) privateSession.checked = sessionOn;
  void autosaveToggle?.applySessionChange(sessionOn);
  liveSession?.visibilityChanged();
}

// A shared preference changed in another window: re-read it here (view/prefs-apply.ts).
onPrefsChanged(detail => {
  applyPrefs(detail.name, {
    appearance: () => { appearanceSettings.applyFromStorage(); },
    typing: () => { typingSettings.applyFromStorage(); },
    tabIndent: () => { applyTabIndentFromStorage(); },
    autosave: () => { applyPrivateSessionFromStorage(); },
    findOptions: () => { resetOptions(); },
    layout: () => { resetLayout(); },
  });
}, { skipOrigin: prefsOrigin });

// Cross-tab: CustomEvent prefs sync stays same-document; other top-level tabs only get
// `storage`. Run the session last-save / mirror path when Private session changes (#260 P1).
window.addEventListener('storage', event => {
  if (event.key !== null && event.key !== AUTOSAVE_PREF_KEY) return;
  applyPrivateSessionFromStorage();
});

// Host page registers the service worker and shows the update notice once (#175 step 3).
if (!liveLease && !embedded && 'serviceWorker' in navigator && import.meta.env.PROD) {
  afterPageLoad(() => {
    void navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then(registration => watchForUpdates(registration, {
        prepareReload: prepareUpdateReload,
        reload: reloadAfterUpdate,
        cancelReload: () => { leaveGuards.cancelUpdateReload(); },
        dismissedKey: updateDismissKey,
      }))
      .catch(() => { /* Editor remains usable without service worker support. */ });
  });
}
if (embedded) {
  // This window's side of the host↔window contract (view/embed-hooks.ts, view/embed-api.ts).
  installEmbedHooks({
    prefsOrigin,
    leaveGuards,
    setFocusMode: applyFocusModeOnly,
    getTitle: () => draftTitle.value.trim() || UNTITLED_TITLE,
    setTitle, commitTitle, applyTitleEdit, openFind,
    toggleOnShortcut: typingSettings.toggleOnShortcut,
  });
  // Catch prefs the host broadcast before this iframe finished booting.
  syncAutosaveCheckboxFromStorage();
  try { applyTabIndentFromStorage(); } catch { /* optional */ }
  try { appearanceSettings.applyFromStorage(); } catch { /* optional */ }
  try { typingSettings.applyFromStorage(); } catch { /* optional */ }
  // Do not rememberActive() here: initializeDrafts() still needs the prior
  // session/?doc= selection. Publishing the temporary blank id early would
  // overwrite it and leave secondary host windows blank after reload (#175 s8).
}


/** Invalidate old writers immediately; success is separate from deletion/versionchange. */
function handleStorageClear(): void {
  sharedReuse?.dispose();
  workspace.bumpSessionGeneration();
  focusHandoff?.cancel(); saver.cancel(); changeWriter.abandon();
  state.storageCleared = true; state.storageGeneration++;
  state.db?.close(); state.db = undefined;
  const held = state.ownership; state.ownership = undefined; void held?.release();
  state.storageProblem = 'Storage is being cleared.';
  liveSession?.visibilityChanged();
  recoveryNotice.hidden = false; recoveryNotice.textContent = state.storageProblem;
  syncAutosaveControl();
}
function finishStorageClear(detail: { documentId?: string; failed?: true }): void {
  if (detail.documentId) {
    // Ordinary copies retain their revision/identity and use the normal deleted signal.
    try { clearDocumentMetadata(sessionStorage, detail.documentId); }
    catch { if (!detail.failed) notifyStorageClear(detail.documentId, true); }
    if (detail.failed) { recoveryNotice.hidden = false; recoveryNotice.textContent = 'Some local data could not be cleared.'; }
    void refreshDrafts().catch(() => {});
  } else if (detail.failed) {
    if (!state.storageCleared) handleStorageClear();
    state.storageProblem = 'Some local data could not be cleared. Retry before leaving this device.';
    recoveryNotice.hidden = false; recoveryNotice.textContent = state.storageProblem;
  }
}
function stopForClearReload(): void {
  handleStorageClear();
  reloadBackup.setSuppressed(true); // Suppress beforeunload, pagehide backup and visibility saves.
}
// The host calls this on every child before reloading itself (including a still-booting editor).
exposeEditorWindowApi({ __typebridgeStopForStorageClear: stopForClearReload });
onStorageClear(detail => { if (!liveSeed || !detail.documentId || detail.documentId === liveSeed.draft.id) finishStorageClear(detail); });
installStorageClearReload({
  stop: stopForClearReload,
  delegate: here => {
    const reloadHost = embedded ? hostPageApi()?.__typebridgeReloadAfterStorageClear : undefined;
    if (!reloadHost) return false;
    reloadHost(here); return true;
  },
});
try {
  if (liveLease) throw new Error('Isolated live host');
  const parentNotice = embedded && windowId === 'main' ? window.parent.document.documentElement.dataset.clearedNotice : undefined;
  const notice = parentNotice === 'here' || parentNotice === 'elsewhere' ? 'elsewhere' : takeClearedNotice(sessionStorage);
  if (notice) { recoveryNotice.hidden = false; recoveryNotice.textContent = clearedNoticeText(notice); }
} catch { /* Optional one-shot notice when session storage is unavailable. */ }
if (!liveLease) setupClearLocalData();
document.querySelector<HTMLButtonElement>('#clear-document-data')?.addEventListener('click', () => { if (!liveLease) void autosaveToggle?.clearSavedData(); });

// Hosted owners can confirm exact saved-copy activation. Readers still use the
// existing safe matching/create path until #330 requester integration ships.
if (embedded && !viewMode && windowId && !state.storageCleared) {
  sharedReuse = installEditorSharedReuse({
    ownerInstanceId: instanceId,
    capture: () => {
      const fence = state.ownership?.peekFence();
      let publicSession = false;
      try { publicSession = localStorage.getItem(AUTOSAVE_PREF_KEY) !== 'off'; } catch { /* No cached fallback. */ }
      const excluded = sharedCopyRecoveryExclusions();
      const host = hostPageApi();
      let canActivate = false;
      try { canActivate = host?.__typebridgeHasExistingEditor?.(windowId, state.active.id, window) === true; } catch { /* Unavailable host. */ }
      const journal = recovery.currentJournal();
      const memoryRecoveryClear = !journal || journal.documentId !== state.active.id
        || sameFields(journal, { ...state.active, title: draftTitle.value.trim() || UNTITLED_TITLE, text: field.value });
      return {
        db: state.db, ownership: state.ownership,
        sessionGeneration: workspace.sessionGeneration(), storageGeneration: state.storageGeneration,
        live: {
          documentId: state.active.id, revision: state.active.revision,
          ownerInstanceId: fence?.instanceId ?? '', fence: fence?.fence ?? 0,
          fields: { title: draftTitle.value.trim() || UNTITLED_TITLE, text: field.value, format: documentFormat(state.active) },
          storageReady: !!state.db && !state.storageProblem && !state.storageCleared && !state.viewMissing && !state.deletedElsewhere,
          publicSession, autosaveOn: autosave.checked && !autosave.disabled,
          ownsLock: !!fence && !!state.ownership && state.ownership.documentId === state.active.id && !state.editBlock,
          canActivate, recoveryClear: !!excluded && !excluded.has(state.active.id) && memoryRecoveryClear,
          documentPrivate: state.active.private === true,
          composing: [editor, titleEditor, findEditor, replaceEditor].some(input => input.composing),
          transitioning: state.transitioning || state.deleting || state.loadingDraft || state.transferFrozen || takeover.ownershipRetryPending()
            // Rendered presentation is read-only without freezing the held owner.
            || field.disabled || (field.readOnly && !renderedMode) || reloadBackup.suppressed(),
          saving: !!saver.inFlight(), saveFailed: state.saveFailed,
          pendingChanges: workspace.dirty(), dirty: workspace.dirty(),
        },
      };
    },
    activate: request => hostPageApi()?.__typebridgeActivateExistingEditor?.(windowId, request.documentId, window) === true,
  });
}


// Real ordinary editor host mount for an already validated, one-shot internal
// Live Share lease. The shipped editor entry has no launch path to this code.
if (liveLease && liveSeed) {
  const lease = liveLease, seed = liveSeed;
  const controls = createLiveMainControls(document, document.querySelector('.topbar')!, seed.mode);
  const identityCurrent = () => state.active.id === seed.draft.id && workspace.documentId() === seed.draft.id;
  let closing = false, shownLive = false, released: Promise<void> | undefined;
  const mayRecoverLocal = () => !closing && identityCurrent() && !state.storageCleared && !state.storageProblem && !privateNow(state.active);
  const allowed = () => lease.active() && mayRecoverLocal() && (seed.mode === 'view' || !!state.db);
  const localAccess = () => allowed() && !viewMode && identityCurrent() && !!state.ownership && state.ownership.documentId === seed.draft.id && !state.editBlock && !state.transferFrozen;
  const mainSurface = createMainLiveSurface({
    editor, titleEditor, snapshot, workspace, saveSoon: saver.saveSoon, rendered: () => renderedMode, viewMode, persistenceAccess: localAccess,
    applyRemoteReadOnly: blocked => { liveRemoteBlocked = blocked; applyEditAccess(); syncMutationControls(); updateSaveIndicator(); },
    setFormat: format => { state.active.format = format; },
    withoutEditTracking: apply => {
      const old = state.suppressEditTracking; state.suppressEditTracking = true;
      try { apply(); } finally { state.suppressEditTracking = old; }
    },
    afterBaseline: () => {
      syncTitleTooltip(); updateStats(); updateSaveIndicator(); markdownView?.sync();
    },
  });
  const setLiveReadOnly = mainSurface.surface.setReadOnly;
  async function recoverLocalCopy(frozen: StoredDraft): Promise<boolean> {
    if (!mayRecoverLocal() || frozen.id !== seed.draft.id) return false;
    const generation = state.storageGeneration;
    const copy: StoredDraft = { ...frozen, id: crypto.randomUUID(), revision: 0, updatedAt: Date.now() };
    delete copy.localLiveMirror; delete copy.private; delete copy.inputEpoch; delete copy.upTo;
    const supplied = state.db;
    const db = supplied ?? await openDraftDatabase();
    try {
      if (!mayRecoverLocal() || generation !== state.storageGeneration) return false;
      const result = await commitDraft(db, copy, 0);
      if (result.ok) { postSignal('saved', result.draft.id, result.draft.revision); return true; }
      return false;
    } finally { if (!supplied) db.close(); }
  }
  const releaseLocal = () => released ??= releaseLiveMirror(state, {
    cancel: saver.cancel, inFlight: saver.inFlight,
    preserve: async () => {
      if (seed.mode !== 'edit' || !workspace.dirty() || !mayWrite() || !state.db || !state.ownership) return;
      journalEdit();
      await persist();
    },
    drain: saver.drainChanges,
  }).finally(() => { liveLocalReleased = true; syncMutationControls(); updateSaveIndicator(); });
  void (async () => {
    try {
      await ownerReady;
      await initializeLiveMirror(state, seed, {
        active: lease.active, privateNow: () => privateNow(state.active),
        openDatabase: () => openDraftDatabase(handleDatabaseUpgrade),
        get: getStoredDraft, acquire: acquireFor, install: installOwnership,
        show: () => showDraft({ restorePosition: false }), persist, workspace,
      });
      if (!lease.active()) throw new Error('Live mirror unavailable');
      field.disabled = false; draftTitle.disabled = false; findInput.disabled = false; replaceInput.disabled = false;
      markdownView?.sync();
      const detach = () => {
        closing = true; liveSession = undefined; controls.detach(); setLiveReadOnly(true);
        void releaseLocal();
        document.removeEventListener('visibilitychange', visibility);
        window.removeEventListener('pagehide', pageHide);
        if (!shownLive) delete document.documentElement.dataset.liveMounted;
        else controls.disconnected();
      };
      const visibility = () => liveSession?.visibilityChanged();
      const pageHide = () => { liveSession?.close(); detach(); };
      lease.complete({
        workspace, editor: mainSurface.surface, ordinarySaver: saver,
        allowed, mayRecoverLocal, mayEditLocal: mainSurface.mayEditLocal, mayPublish: () => mayWrite() && localAccess(),
        visible: () => document.visibilityState === 'visible', recoverCopy: recoverLocalCopy,
        status: controls.status, autoPublish: seed.mode === 'edit', detach,
        attachSession(session, closeSession) {
          liveSession = session;
          controls.attach(session, async () => {
            // Explicit Close preserves local dirty text. A failed/blocked local
            // save keeps this host open; it never opens another ordinary doc.
            const wasBlocked = liveRemoteBlocked;
            closing = true; session.visibilityChanged(); setLiveReadOnly(true);
            if (seed.mode === 'edit' && workspace.dirty()) {
              const saved = await persist();
              if (!saved.saved || saved.conflict || workspace.dirty()) { closing = false; setLiveReadOnly(wasBlocked); session.visibilityChanged(); return false; }
            }
            closeSession();
            await releaseLocal();
            window.location.assign('/editor.html');
            return true;
          });
          document.addEventListener('visibilitychange', visibility);
          window.addEventListener('pagehide', pageHide, { once: true });
          shownLive = true; document.documentElement.dataset.liveMounted = '1';
        },
      });
    } catch {
      lease.fail(); controls.detach(); closing = true; setLiveReadOnly(true);
      await releaseLocal();
      const status = document.getElementById('live-boot-message');
      if (status) status.textContent = 'Live document could not be opened safely. No ordinary document was opened.';
    }
  })();
}
