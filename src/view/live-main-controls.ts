import type { LiveMode, LiveSessionStatus, createLiveDocumentSession } from './live-document-session';

const STATUS: Record<LiveSessionStatus, string> = {
  'revision-limit': 'This working copy reached its saved-revision limit. Publishing is disabled. Keep any local edits as a separate copy; the owner can revoke this link and explicitly start a new working copy from the last accepted revision.',
  synced: 'Up to date with the shared copy.',
  'local-unsent': 'Local edits have not been published.',
  'remote-pending': 'A newer shared revision is waiting.',
  'history-recovery': 'New revision available. Keep a local copy to preserve Undo/Redo before loading it.',
  conflict: 'A newer shared revision exists or a prior write needs reconciliation. Your text is kept.',
  unavailable: 'Shared service unavailable, rate limited, or write acknowledgement unknown. Your text is kept; automatic sync backs off and reconciles before retrying.',
  denied: 'Shared access ended. Your downloaded text is kept; publishing is disabled. Previously sent edits may already have been saved.',
  paused: 'Shared sync paused. Your text is kept.',
  'auto-paused': 'Automatic publishing paused after repeated failures. Your local text is kept. Use Publish now to retry.',
};

/** Small UI using the actual main host's existing editor surface. No identity,
 * ciphertext, token, key or raw exception is inserted into the DOM. */
export function createLiveMainControls(doc: Document, anchor: Element, mode: LiveMode) {
  const panel = doc.createElement('section');
  panel.setAttribute('aria-label', 'Live Share');
  const label = doc.createElement('p');
  label.textContent = mode === 'edit'
    ? 'Live Share · Edit. A separate local document stores your edits and history on this device. Saved local edits publish automatically when connected. Publish now is optional: use it to request immediate publishing. Publishing updates the shared copy, not the original.'
    : 'Live Share · View. The shared text stays in memory unless you explicitly keep a local copy.';
  const status = doc.createElement('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const result = doc.createElement('p'); result.setAttribute('role', 'status');
  const button = (text: string, action: () => Promise<unknown>) => {
    const b = doc.createElement('button'); b.type = 'button'; b.textContent = text; b.disabled = true;
    b.addEventListener('click', () => {
      if (b.disabled) return;
      b.disabled = true;
      void action().catch(() => { result.textContent = 'Action failed. Your text has not been discarded.'; })
        .finally(() => { if (attached) refresh(); });
    });
    return b;
  };
  let session: ReturnType<typeof createLiveDocumentSession> | undefined;
  let attached = false, current: LiveSessionStatus = 'paused', busy = false;
  let finish: (() => Promise<boolean>) | undefined;
  const run = async (action: () => Promise<boolean>, yes: string, no: string) => {
    if (!attached || busy) return;
    busy = true; refresh();
    try { result.textContent = await action() ? yes : no; }
    finally { busy = false; }
  };
  const save = button('Publish now', () => run(() => session!.save(), 'Shared copy is up to date.', 'Not confirmed. Local text is kept.'));
  const recover = button('Keep local copy and load latest', () => run(() => session!.recoverAndAdopt(), 'Local copy saved; latest shared revision loaded.', 'Latest revision not loaded. Your text is kept.'));
  const keep = button('Keep a local copy', () => run(() => session!.keepLocalCopy(), 'A separate local copy was saved.', 'Local copy could not be confirmed. Your text is kept.'));
  const close = button('Close Live Share', () => run(() => finish!(), 'Live Share closed.', 'Could not safely close. Your text is kept.'));
  save.hidden = mode === 'view';
  function refresh() {
    save.disabled = !attached || busy || mode === 'view' || current === 'denied' || current === 'paused' || current === 'unavailable' || current === 'conflict' || current === 'history-recovery' || current === 'remote-pending' || current === 'revision-limit' || session?.revisionLimit() === true;
    recover.disabled = !attached || busy || !session?.pending() || current === 'denied';
    keep.disabled = !attached || busy;
    close.disabled = !attached || busy;
  }
  panel.append(label, status, result, save, recover, keep, close);
  anchor.after(panel);
  return {
    status(next: LiveSessionStatus) { current = next; status.textContent = STATUS[next]; refresh(); },
    attach(next: ReturnType<typeof createLiveDocumentSession>, onClose: () => Promise<boolean>) {
      session = next; finish = onClose; attached = true; current = next.revisionLimit() ? 'revision-limit' : 'synced'; status.textContent = STATUS[current]; refresh();
    },
    detach() { attached = false; session = undefined; finish = undefined; refresh(); },
    disconnected() { status.textContent = 'Live session closed. Local text remains here. Copy it before leaving if it is not saved.'; },
  };
}
