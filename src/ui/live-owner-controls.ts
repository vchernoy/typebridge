/**
 * Owner-only Live Share management panel, off by default: live-owner-production.ts installs it in
 * builds with Live Share. The caller must be an explicitly enabled administrative/editor surface
 * with an authenticated owner and a selected *saved account* original.
 *
 * This module puts the controls together. live-owner-panel.ts (the elements) shows what
 * live-owner-presentation.ts derives from live-owner-copies.ts (the selected copy and its link,
 * which goes only to the clipboard, on an explicit Copy). live-owner-lifetime.ts ends them, and
 * live-owner-action-gate.ts runs one action at a time: live-owner-links.ts, live-owner-copy-choice.ts,
 * live-owner-recovery.ts, live-owner-save-back.ts and live-owner-open-window.ts. An action on an
 * existing copy starts with live-owner-inspection.ts, which reads its current state.
 */
import { unlockStamp } from '../account/unlock-identity';
import { listOwnedLiveCopies, type OwnedLiveCopyPage } from '../account/live-share-discovery';
import { trustedLiveOrigin } from '../account/live-share-transport';
import type { LiveOwnerAccount } from '../account/live-share-owner';
import type { LiveIdentity } from '../account/live-share-protocol';
import { askConfirmChoice, type ConfirmChoiceOptions } from './confirm-dialog';
import { showOwnedLiveHistoryComparison } from './history-dialog';
import type { AccountDocumentsDeps } from './account-documents';
import { createLiveOwnerActionGate, type LiveOwnerAction } from './live-owner-action-gate';
import { createLiveOwnerCopies, startingIdentity } from './live-owner-copies';
import { createLiveOwnerCopyChoice } from './live-owner-copy-choice';
import { createLiveOwnerInspection } from './live-owner-inspection';
import { createLiveOwnerLifetime } from './live-owner-lifetime';
import { createLinkResultReport } from './live-owner-link-result';
import { createLiveOwnerLinks } from './live-owner-links';
import { createOwnerWindowOpener, type OpenOwner, type PrepareOwnerWindow } from './live-owner-open-window';
import { createLiveOwnerPanel } from './live-owner-panel';
import { liveOwnerView, type LiveOwnerControl } from './live-owner-presentation';
import { createLiveOwnerRecovery, type RecoveryContent } from './live-owner-recovery';
import { createLiveOwnerSaveBack } from './live-owner-save-back';

export interface LiveOwnerControlsDeps {
  document: Document;
  container: Element;
  account: LiveOwnerAccount;
  /** Explicitly chosen existing private account document, never a local draft ID. */
  originalId: string;
  /** Account identity captured alongside the explicitly selected original. */
  expectedKeyId: string;
  /** Verified owner discovery page, loaded for this exact selected original. */
  initialCopies?: OwnedLiveCopyPage;
  returnFocus?: HTMLElement;
  initialIdentity?: LiveIdentity;
  origin: string;
  enabled: () => boolean;
  signal: AbortSignal;
  now?: () => number;
  /** Actual ordinary Open-as-new path; no shared/original overwrite. */
  recover: (content: RecoveryContent, signal: AbortSignal) => Promise<boolean>;
  /** Fresh independent owner host, never an existing ordinary editor replacement. */
  openOwner?: OpenOwner;
  /** Actual popup reservation must run synchronously in its click event. */
  prepareOwnerWindow?: PrepareOwnerWindow;
  confirm?: (options: ConfirmChoiceOptions) => Promise<boolean>;
  history?: typeof showOwnedLiveHistoryComparison;
  clipboard?: (value: string) => Promise<void>;
}

const originalIdValid = (id: string) => /^[A-Za-z0-9_-]{1,64}$/.test(id);

/** The only state returned is the panel and a teardown capability, no secret
 * or account metadata. Tests can use the same buttons with synthetic DOM. */
export function mountLiveOwnerControls(deps: LiveOwnerControlsDeps): { detach: () => void } | undefined {
  if (!deps.enabled() || deps.signal.aborted || !originalIdValid(deps.originalId)) return;
  const unlock = unlockStamp(deps.account.unlocked);
  if (!unlock || unlock.keyId !== deps.expectedKeyId) return;
  let origin: string;
  try { origin = trustedLiveOrigin(deps.origin); } catch { return; }
  const identity = startingIdentity(deps.initialIdentity, deps.initialCopies);
  if (deps.initialIdentity && !identity) return;

  const { account, originalId, expectedKeyId: keyId, openOwner, prepareOwnerWindow } = deps;
  const canOpenOwner = !!(openOwner || prepareOwnerWindow);
  const now = deps.now ?? Date.now;

  const copies = createLiveOwnerCopies({ page: deps.initialCopies, identity, onChoices: () => showChoices() });
  const panel = createLiveOwnerPanel({
    document: deps.document, canOpenOwner,
    onPress: (control, button) => gate.run(button, actions[control]),
    onChoose: id => choice.choose(id),
    onClose: () => {
      lifetime.end();
      if (deps.returnFocus?.isConnected) deps.returnFocus.focus({ preventScroll: true });
    },
  });
  const lifetime = createLiveOwnerLifetime({
    account, unlock, enabled: () => deps.enabled(), signal: deps.signal, forget: copies.clear, remove: panel.remove,
  });
  const tell = (text: string): void => { if (lifetime.active()) panel.announce(text); };
  const showChoices = (): void => panel.showChoices(copies.selected());
  const refresh = (): void => {
    // First: asking can find the account idle for too long, which locks it and ends the controls.
    const blocked = gate.busy() || !lifetime.active();
    panel.show(liveOwnerView(copies.selected(), canOpenOwner, blocked));
  };
  const gate = createLiveOwnerActionGate({ lifetime, confirm: deps.confirm ?? askConfirmChoice, tell, refresh, restoreFocus: panel.restoreFocus });
  const { ask } = gate;

  const inspection = createLiveOwnerInspection({ account, originalId, keyId, lifetime, copies });
  const choice = createLiveOwnerCopyChoice({ account, originalId, canOpenOwner, lifetime, copies, inspection, busy: gate.busy, refresh, tell });
  const links = createLiveOwnerLinks({
    account, originalId, origin, now, lifetime, copies, inspection, permission: panel.permission, ask, tell,
    report: createLinkResultReport({ originalId, now, canOpenOwner, lifetime, copies, tell }),
    clipboard: deps.clipboard ?? (value => navigator.clipboard.writeText(value)),
  });
  const recovery = createLiveOwnerRecovery({
    account, originalId, lifetime, inspection, ask, tell,
    showHistory: deps.history ?? showOwnedLiveHistoryComparison,
    recover: (content, signal) => deps.recover(content, signal),
  });
  const openWindow = createOwnerWindowOpener({ originalId, keyId, lifetime, inspection, prepareOwnerWindow, openOwner, tell });
  const actions: Record<LiveOwnerControl, LiveOwnerAction> = {
    create: links.create, copy: links.copy, revoke: links.revoke, reissue: links.reissue, continueCopy: links.continueCopy,
    check: choice.check, firstPage: choice.firstPage, nextPage: choice.nextPage,
    keepLatest: recovery.keepLatest, history: recovery.history,
    saveBack: createLiveOwnerSaveBack({ document: deps.document, account, originalId, lifetime, inspection, ask, tell }),
    ownerEdit: () => openWindow('edit'), ownerView: () => openWindow('view'),
  };

  if (!lifetime.start()) return;
  panel.appendTo(deps.container);
  showChoices();
  refresh();
  return { detach: lifetime.end };
}

/** Disabled injection for the existing Open from account picker. Every
 * explicit selection queries the owner-indexed backend. No management index
 * or share capability is persisted or carried across account unlocks. */
export function createLiveOwnerPickerAction(deps: Omit<LiveOwnerControlsDeps, 'originalId' | 'expectedKeyId' | 'initialIdentity' | 'initialCopies' | 'returnFocus'>): NonNullable<AccountDocumentsDeps['liveShare']> & { detach: () => void } {
  let panel: ReturnType<typeof mountLiveOwnerControls>, detached = false;
  let pending: AbortController | undefined;
  let unlocked = unlockStamp(deps.account.unlocked);
  const enabled = () => !detached && deps.enabled() && !deps.signal.aborted && !!deps.account.unlocked;
  const clear = () => { pending?.abort(); pending = undefined; panel?.detach(); panel = undefined; };
  const unsubscribe = deps.account.onChange(state => {
    const current = unlockStamp(deps.account.unlocked);
    if (state.kind !== 'unlocked' || current !== unlocked) { clear(); unlocked = current; }
  });
  const detach = () => {
    if (detached) return;
    detached = true; clear(); unsubscribe(); deps.signal.removeEventListener('abort', detach);
  };
  deps.signal.addEventListener('abort', detach, { once: true });
  if (deps.signal.aborted) detach();
  return {
    enabled,
    async manage(selection, returnFocus) {
      if (!enabled() || deps.account.unlocked?.keyId !== selection.keyId) return false;
      clear();
      const request = new AbortController(), capturedUnlock = unlockStamp(deps.account.unlocked);
      pending = request;
      const active = () => enabled() && pending === request && !request.signal.aborted && unlockStamp(deps.account.unlocked) === capturedUnlock;
      try {
        const copies = await listOwnedLiveCopies(deps.account, selection.id, undefined, request.signal, active);
        if (!active()) return false;
        panel = mountLiveOwnerControls({ ...deps, originalId: selection.id, expectedKeyId: selection.keyId, returnFocus, initialCopies: copies });
        return !!panel;
      } catch { return false; }
      finally { if (pending === request) pending = undefined; }
    },
    detach,
  };
}
