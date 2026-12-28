/** Disabled #692 host seam: reuse the ordinary Editor, Workspace, Saver, and
 * StoredDraft (including its history, recovery and local change-log fields).
 * Remote persistence contains ONLY title/text/format; no new editor or draft store. */
import type { AccountDocumentContent } from '../account/documents';
import type { LiveIdentity } from '../account/live-share-document';
import { LIVE_REVISION_MAX } from '../account/live-share-protocol';
import { documentFields, type DocumentFieldsInput } from '../editor/document-fields';
import type { Editor } from '../editor/editor';
import type { StoredDraft } from '../editor/indexeddb';
import type { SaveResult } from './saver';
import { commandStillCurrent, contentCommandStillCurrent } from './session';
import type { Workspace } from './workspace';

export type LiveMode = 'view' | 'edit';
export type LiveSnapshot = { identity: LiveIdentity; role: LiveMode; content: AccountDocumentContent };
export type LiveRead = { kind: 'snapshot'; snapshot: LiveSnapshot } | { kind: 'denied' } | { kind: 'unavailable'; retryAfterMs?: number };
export type LiveWriteContext = 'manual' | 'auto';
export type LiveCommit = { kind: 'saved'; identity: LiveIdentity } | { kind: 'conflict' } | { kind: 'revision-limit' } | { kind: 'denied' } | { kind: 'unavailable'; retryAfterMs?: number };

/** Transport must authenticate and validate ciphertext/AAD. No capability or key in this session. */
export interface LiveDocumentStore {
  read(signal: AbortSignal): Promise<LiveRead>;
  commit(base: LiveIdentity, content: AccountDocumentContent, signal: AbortSignal, context?: LiveWriteContext): Promise<LiveCommit>;
  dispose?(): void;
}

export interface LiveEditorSurface {
  snapshot(): StoredDraft;
  composing(): boolean;
  wouldLoseHistory(next: AccountDocumentContent): boolean;
  applyBaseline(next: AccountDocumentContent, recovered: boolean): void;
  setReadOnly(readOnly: boolean): void;
}

export function liveContent(fields: DocumentFieldsInput): AccountDocumentContent {
  const { title, text, format } = documentFields(fields);
  return { title, text, format };
}

const sameContent = (a: AccountDocumentContent, b: AccountDocumentContent) => a.title === b.title && a.text === b.text && a.format === b.format;
const sameCopy = (a: LiveIdentity, b: LiveIdentity) => a.id === b.id && a.generation === b.generation && a.epoch === b.epoch;
const sameHead = (a: LiveIdentity, b: LiveIdentity) => sameCopy(a, b) && a.revision === b.revision && a.commitId === b.commitId;
const snapshotCopy = (v: LiveSnapshot): LiveSnapshot => ({ identity: { ...v.identity }, role: v.role, content: { ...v.content } });

/** Load only changed fields via the existing Editor.load. Unchanged Undo/Redo stacks,
 * Find/Replace and input state are untouched. Host must suppress ordinary tracking
 * during the synchronous baseline load, then run its existing save/render bookkeeping. */
export function createLiveEditorSurface(deps: {
  editor: Editor;
  titleEditor: Editor;
  snapshot: () => StoredDraft;
  setFormat: (format: AccountDocumentContent['format']) => void;
  withoutEditTracking: (apply: () => void) => void;
  afterBaseline: () => void;
}): LiveEditorSurface {
  const composing = () => deps.editor.composing || deps.titleEditor.composing;
  const wouldLoseHistory = (next: AccountDocumentContent) => (next.text !== deps.editor.field.value && (deps.editor.canUndo || deps.editor.canRedo))
    || (next.title !== deps.snapshot().title && (deps.titleEditor.canUndo || deps.titleEditor.canRedo));
  return {
    snapshot: deps.snapshot,
    composing,
    wouldLoseHistory,
    setReadOnly: value => {
      // Editor.setReadOnly clears its pending transliteration. An unchanged poll
      // isn't a role transition: never break a partially typed digraph.
      for (const editor of [deps.editor, deps.titleEditor]) {
        if (editor.readOnly !== value) editor.setReadOnly(value);
        else if (editor.field.readOnly !== value) editor.field.readOnly = value;
      }
    },
    applyBaseline: (next, recovered) => {
      if (composing() || (!recovered && wouldLoseHistory(next))) throw new Error('Local history or composition still active');
      deps.withoutEditTracking(() => {
        if (next.text !== deps.editor.field.value) deps.editor.load(next.text);
        if (next.title !== deps.snapshot().title) deps.titleEditor.load(next.title);
        if (next.format !== documentFields(deps.snapshot()).format) deps.setFormat(next.format);
      });
      deps.afterBaseline();
    },
  };
}

type OrdinarySaver = { persist(): Promise<SaveResult>; inFlight(): Promise<SaveResult> | undefined };
export type LiveSessionStatus = 'synced' | 'local-unsent' | 'remote-pending' | 'history-recovery' | 'conflict' | 'unavailable' | 'denied' | 'paused' | 'auto-paused' | 'revision-limit';
export const LIVE_POLL_MS = 2_000;
export const LIVE_RATE_BACKOFF_MS = 60_000;
/** Extra coalescing after the ordinary Saver's local debounce. */
export const LIVE_AUTOPUBLISH_MS = 400;
export const LIVE_AUTO_MAX_FAILURES = 4;
export const LIVE_AUTO_BACKOFF_MS = 1_000;

export interface LiveSessionDeps {
  workspace: Workspace;
  editor: LiveEditorSurface;
  ordinarySaver: OrdinarySaver;
  store: LiveDocumentStore;
  initial: LiveSnapshot;
  mode: LiveMode;
  /** False while private, storage is blocked, host is unmounted, or feature is disabled. */
  allowed: () => boolean;
  /** Local recovery is separate from remote authorization; retains ordinary privacy/storage checks. */
  mayRecoverLocal?: () => boolean;
  /** Existing local document ownership/read-only policy, independent of remote grant. */
  mayEditLocal: () => boolean;
  /** Ordinary autosave/ownership/private-mode write gate. */
  mayPublish: () => boolean;
  visible: () => boolean;
  /** Explicit recovery: durably save ordinary draft/history as a NEW document,
   * without switching the represented session. False on failure. */
  recoverCopy: (snapshot: StoredDraft) => Promise<boolean>;
  status: (value: LiveSessionStatus) => void;
  /** Enabled only by a specifically consented writable live host. */
  autoPublish?: boolean;
}

/** Local & remote revisions are separate. Remote ACK never clears the local saver dirty flag. */
export function createLiveDocumentSession(deps: LiveSessionDeps) {
  const workspace = deps.workspace;
  const localId = workspace.documentId(), generation = workspace.sessionGeneration();
  // The ordinary Saver has a construction-time View flag. A View-created host
  // cannot promote itself merely by flipping editor readOnly. It must open a
  // new writable ordinary host/mirror with ownership and its own Saver.
  const writableHost = deps.mode === 'edit';
  let base = snapshotCopy(deps.initial), mode = deps.mode, pending: LiveSnapshot | undefined;
  let storeDisposed = false;
  const disposeStore = () => { if (!storeDisposed) { storeDisposed = true; deps.store.dispose?.(); } };
  let closed = false, denied = false, reconcileBeforeSave = false, limitObserved = false;
  let pollController: AbortController | undefined, writeController: AbortController | undefined, recovering = false;
  let timer: ReturnType<typeof setTimeout> | undefined, polling = false;
  let pollFailures = 0, pollNotBefore = 0;
  let autoTimer: ReturnType<typeof setTimeout> | undefined, autoPending = false;
  let autoIntent: AccountDocumentContent | undefined, autoFailures = 0, retryNotBefore = 0, rateWriteNotBefore = 0;
  const represented = () => !closed && workspace.documentId() === localId && workspace.sessionGeneration() === generation;
  const permitted = () => represented() && deps.allowed() && !deps.editor.snapshot().private && !denied;
  const atCap = () => limitObserved || base.identity.revision >= LIVE_REVISION_MAX || (pending?.identity.revision ?? 0) >= LIVE_REVISION_MAX;
  const writable = () => permitted() && !atCap() && mode === 'edit' && base.role === 'edit' && deps.mayEditLocal() && deps.mayPublish();
  const currentContent = () => liveContent(deps.editor.snapshot());
  const remoteDirty = () => !sameContent(currentContent(), base.content);
  const tell = (status: LiveSessionStatus) => { if (represented()) deps.status(atCap() && status !== 'denied' && status !== 'paused' ? 'revision-limit' : status); };
  const updateAccess = () => {
    if (!represented()) return;
    // Private mode only pauses remote traffic; ordinary host owns its local edit gate.
    const readOnly = denied || atCap() || mode === 'view' || base.role === 'view' || !deps.mayEditLocal();
    workspace.setPaneRole(readOnly ? 'readonly' : 'editable');
    deps.editor.setReadOnly(readOnly);
  };
  const command = () => ({
    sessionId: workspace.sessionId, paneId: workspace.activePaneId(), paneGeneration: workspace.paneGeneration(),
    sessionGeneration: workspace.sessionGeneration(), contentRevision: workspace.contentRevision(),
  });
  const still = (started: ReturnType<typeof command>) => represented() && contentCommandStillCurrent(started, command());
  const samePane = (started: ReturnType<typeof command>) => represented() && commandStillCurrent(started, command());
  const busy = () => !!deps.ordinarySaver.inFlight() || deps.editor.composing();

  function cancelAuto(): void { clearTimeout(autoTimer); autoTimer = undefined; }
  function clearAutoIntent(): void { autoPending = false; autoIntent = undefined; autoFailures = 0; retryNotBefore = 0; cancelAuto(); }
  function autoFailed(intent: AccountDocumentContent, retryAfterMs = 0): void {
    // An older in-flight automatic attempt must not burn the budget for a
    // distinct newly persisted edit. It still requires authoritative reread.
    if (!autoIntent || !sameContent(autoIntent, intent)) return;
    autoFailures++;
    retryNotBefore = Date.now() + Math.max(retryAfterMs, LIVE_AUTO_BACKOFF_MS * 2 ** Math.min(autoFailures - 1, LIVE_AUTO_MAX_FAILURES - 1));
  }
  const localStatus = (): LiveSessionStatus => !remoteDirty() ? 'synced'
    : autoPending && autoFailures >= LIVE_AUTO_MAX_FAILURES ? 'auto-paused' : 'local-unsent';
  function scheduleAuto(): void {
    if (!deps.autoPublish || !autoPending || !represented() || atCap()) { if (atCap()) clearAutoIntent(); return; }
    if (!remoteDirty()) { clearAutoIntent(); return; }
    if (autoFailures >= LIVE_AUTO_MAX_FAILURES) return;
    // A timer is never permission to publish unsaved local text, a stale or
    // ambiguous base, a conflicted local save, or a hidden/IME/frozen window.
    if (autoTimer !== undefined || !writable() || !deps.visible() || workspace.dirty() ||
        busy() || pending || reconcileBeforeSave || writeController || recovering) return;
    autoTimer = setTimeout(() => {
      autoTimer = undefined;
      if (!autoPending || autoFailures >= LIVE_AUTO_MAX_FAILURES || !writable() || !deps.visible() || workspace.dirty() || busy() ||
          pending || reconcileBeforeSave || writeController || recovering || !remoteDirty()) return;
      // Only the normal save path can issue CAS. No separate writer and no
      // retry loop around an ambiguous or conflicting network response.
      void save('auto');
    }, Math.max(LIVE_AUTOPUBLISH_MS, Math.max(retryNotBefore, rateWriteNotBefore) - Date.now()));
  }

  /** Invoked by the ordinary Saver only after a successful local commit and
   * after its in-flight promise was cleared. Search/input-only changes are not
   * remote dirty; failures/conflict-copy saves cancel automatic publication. */
  function noteLocalSave(result: SaveResult): void {
    if (!deps.autoPublish || !represented() || !writableHost || atCap()) { if (atCap()) clearAutoIntent(); return; }
    if (!result.saved || result.conflict || workspace.dirty()) { autoPending = false; cancelAuto(); return; }
    if (!remoteDirty()) { clearAutoIntent(); return; }
    const next = currentContent();
    if (!autoIntent || !sameContent(autoIntent, next)) { autoIntent = { ...next }; autoFailures = 0; retryNotBefore = 0; }
    autoPending = true;
    // Local-only saves do not reset a failed intent's retry budget.
    cancelAuto(); scheduleAuto();
  }

  function rejectAccess() { clearAutoIntent(); denied = true; pending = undefined; disposeStore(); updateAccess(); tell('denied'); }

  function consider(snapshot: LiveSnapshot, started: ReturnType<typeof command>, recovered = false): void {
    if (!permitted() || !deps.visible() || !samePane(started)) return;
    if (!sameCopy(base.identity, snapshot.identity) || snapshot.identity.revision < base.identity.revision ||
        (snapshot.identity.revision === base.identity.revision && (!sameHead(base.identity, snapshot.identity) || !sameContent(base.content, snapshot.content)))) {
      rejectAccess(); return;
    }
    if (sameHead(base.identity, snapshot.identity)) {
      if (pending) { rejectAccess(); return; } // a previously observed newer head vanished
      reconcileBeforeSave = false; base.role = snapshot.role; updateAccess();
      tell(localStatus()); return;
    }
    if (pending && (snapshot.identity.revision < pending.identity.revision ||
        (snapshot.identity.revision === pending.identity.revision && !sameHead(snapshot.identity, pending.identity)))) { rejectAccess(); return; }
    pending = snapshotCopy(snapshot);
    if (atCap()) clearAutoIntent();
    base.role = snapshot.role; updateAccess();
    if (!still(started) || busy()) { tell('remote-pending'); return; }
    if (sameContent(currentContent(), snapshot.content)) {
      // Already exactly the saved content: preserve all local history (including lost ACK).
      base = snapshotCopy(snapshot); pending = undefined; reconcileBeforeSave = false; clearAutoIntent(); updateAccess(); tell('synced'); return;
    }
    if (!recovered && (workspace.dirty() || remoteDirty())) { tell('conflict'); return; }
    if (!recovered && deps.editor.wouldLoseHistory(snapshot.content)) { tell('history-recovery'); return; }
    // Synchronous, fenced ordinary editor load. Block publishing throughout callbacks.
    reconcileBeforeSave = true;
    deps.editor.applyBaseline(snapshot.content, recovered);
    base = snapshotCopy(snapshot); pending = undefined; reconcileBeforeSave = false; clearAutoIntent(); updateAccess(); tell('synced');
  }

  function pollFailed(retryAfterMs = 0): void {
    pollFailures = Math.min(pollFailures + 1, 5);
    // 4, 8, 16, 32, 60 seconds after repeated 429/5xx/network errors.
    // Avoid synchronized retry spikes; no jitter needed on the healthy path.
    pollNotBefore = Date.now() + Math.max(retryAfterMs, Math.min(60_000, LIVE_POLL_MS * 2 ** pollFailures)) + Math.floor(Math.random() * 500);
  }
  async function poll(respectBackoff = false): Promise<void> {
    if ((respectBackoff && Date.now() < pollNotBefore) || !permitted() || !deps.visible() || pollController || writeController || recovering || busy()) return;
    const controller = new AbortController(); pollController = controller;
    const started = command();
    try {
      const result = await deps.store.read(controller.signal);
      if (controller.signal.aborted || !permitted() || !deps.visible() || !samePane(started)) return;
      if (result.kind === 'denied') { rejectAccess(); return; }
      if (result.kind === 'unavailable') { pollFailed(result.retryAfterMs); tell('unavailable'); return; }
      pollFailures = 0; pollNotBefore = 0;
      consider(result.snapshot, started);
    } catch { if (!controller.signal.aborted && permitted() && samePane(started)) { pollFailed(); tell('unavailable'); } }
    finally { if (pollController === controller) pollController = undefined; scheduleAuto(); }
  }

  /** Host calls AFTER normal save lifecycle settles (never within its own promise), or explicit Save. Local preservation always
   * precedes remote upload. Conflicts/unknown ACK require an authoritative poll first. */
  async function save(context: LiveWriteContext = 'manual'): Promise<boolean> {
    if (context === 'auto' && Date.now() < rateWriteNotBefore) return false;
    if (atCap()) { if (permitted()) tell('revision-limit'); return false; }
    if (!writable() || !deps.visible() || writeController || recovering || deps.editor.composing()) return false;
    if (pending || reconcileBeforeSave) { tell('conflict'); return false; }
    if (!remoteDirty()) return true;
    cancelAuto(); pollController?.abort();
    const controller = new AbortController(); writeController = controller;
    const started = command();
    let attempted: AccountDocumentContent | undefined;
    try {
      const local = await deps.ordinarySaver.persist();
      if (!writable() || !deps.visible() || controller.signal.aborted || !samePane(started) || !local.saved || local.conflict || workspace.dirty() || busy()) return false;
      if (pending || reconcileBeforeSave) { tell('conflict'); return false; }
      const frozen = currentContent(), expected = { ...base.identity };
      if (sameContent(frozen, base.content)) return true;
      reconcileBeforeSave = true;
      attempted = frozen;
      const response = await deps.store.commit(expected, frozen, controller.signal, context);
      if (response.kind === 'unavailable' && response.retryAfterMs) rateWriteNotBefore = Date.now() + response.retryAfterMs;
      if (context === 'auto' && response.kind !== 'saved' && response.kind !== 'denied' && response.kind !== 'revision-limit') { autoFailed(frozen, response.kind === 'unavailable' ? response.retryAfterMs : undefined); attempted = undefined; }
      if (!writable() || !deps.visible() || controller.signal.aborted || !samePane(started) || !sameHead(base.identity, expected)) return false;
      if (response.kind === 'denied') { rejectAccess(); return false; }
      if (response.kind === 'revision-limit') { limitObserved = true; clearAutoIntent(); updateAccess(); tell('revision-limit'); return false; }
      if (response.kind === 'conflict') { tell('conflict'); return false; }
      if (response.kind === 'unavailable') { tell('unavailable'); return false; }
      const next = response.identity;
      if (!sameCopy(expected, next) || next.revision !== expected.revision + 1 || next.commitId === expected.commitId) { if (context === 'auto') autoFailed(frozen); tell('unavailable'); return false; }
      base = { identity: { ...next }, role: base.role, content: { ...frozen } }; reconcileBeforeSave = false;
      if (atCap()) { clearAutoIntent(); updateAccess(); }
      if (autoIntent && sameContent(autoIntent, frozen)) clearAutoIntent();
      tell(localStatus()); return true;
    } catch { if (context === 'auto' && attempted) autoFailed(attempted); if (!controller.signal.aborted && permitted() && samePane(started)) tell('unavailable'); return false; }
    finally { if (writeController === controller) writeController = undefined; scheduleAuto(); }
  }

  /** Explicit user-approved copy preserves normal Undo/Redo and local fields before
   * adopting a newer remote baseline. Revalidate every async step, including latest read. */
  async function recoverAndAdopt(): Promise<boolean> {
    if (!pending || !permitted() || !deps.visible() || writeController || recovering || busy()) return false;
    pollController?.abort();
    const controller = new AbortController(); pollController = controller; recovering = true;
    const started = command();
    try {
      if (!await deps.recoverCopy(structuredClone(deps.editor.snapshot()))) return false;
      if (!permitted() || controller.signal.aborted || !deps.visible() || !still(started) || busy()) return false;
      const result = await deps.store.read(controller.signal);
      if (!permitted() || controller.signal.aborted || !deps.visible() || !still(started) || busy()) return false;
      if (result.kind === 'denied') { rejectAccess(); return false; }
      if (result.kind === 'unavailable') { tell('unavailable'); return false; }
      consider(result.snapshot, started, true);
      return !pending && sameHead(base.identity, result.snapshot.identity);
    } catch { if (!controller.signal.aborted && permitted() && samePane(started)) tell('unavailable'); return false; }
    finally { if (pollController === controller) pollController = undefined; recovering = false; }
  }

  /** Explicit recovery from an invalid/revoked/offline link too. No remote
   * authorization or traffic is needed to preserve already downloaded content.
   * Does not discard or modify the represented ordinary document. */
  async function keepLocalCopy(): Promise<boolean> {
    if (!represented()) return false;
    // Observe terminal outer loss even if the explicit action is local-only.
    deps.allowed();
    if (!(deps.mayRecoverLocal ?? deps.allowed)() || deps.editor.snapshot().private || !deps.visible() || writeController || recovering || busy()) return false;
    pollController?.abort(); recovering = true;
    try { return await deps.recoverCopy(structuredClone(deps.editor.snapshot())); }
    catch { return false; }
    finally { recovering = false; }
  }

  function tick() {
    if (!polling || !represented() || denied) return;
    // Observe lifetime guards even when a failed read backed off network traffic.
    deps.allowed();
    if (denied) return;
    if (Date.now() < pollNotBefore) {
      timer = setTimeout(tick, pollNotBefore - Date.now()); return;
    }
    void poll(true).finally(() => { if (polling && represented()) timer = setTimeout(tick, Math.max(LIVE_POLL_MS, pollNotBefore - Date.now())); });
  }
  updateAccess();
  return {
    poll, save: () => save('manual'), noteLocalSave, recoverAndAdopt, keepLocalCopy, remoteDirty,
    endAccess(): void { if (closed || denied) return; pollController?.abort(); writeController?.abort(); rejectAccess(); },
    base: () => snapshotCopy(base),
    pending: () => pending && snapshotCopy(pending),
    revisionLimit: atCap,
    /** False means this session cannot switch; View-created hosts require a
     * separately constructed writable ordinary host. Never relabel their Saver. */
    setMode(next: LiveMode): boolean {
      if (!represented() || (next === 'edit' && !writableHost)) return false;
      if (mode === next) return true;
      mode = next; cancelAuto(); pollController?.abort(); writeController?.abort(); updateAccess();
      if (mode === 'edit' && permitted() && deps.visible()) void poll(true);
      return true;
    },
    visibilityChanged(): void {
      if (!permitted() || !deps.visible()) pollController?.abort();
      if (!writable() || !deps.visible()) { cancelAuto(); writeController?.abort(); }
      if (!permitted() && !denied) tell('paused');
      updateAccess();
      if (permitted() && deps.visible()) void poll(true);
    },
    start(): void { if (!polling && represented()) { polling = true; tick(); } },
    close(): void { if (closed) return; closed = true; polling = false; clearTimeout(timer); clearAutoIntent(); pollController?.abort(); writeController?.abort(); disposeStore(); },
  };
}
