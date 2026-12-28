/** Disabled owner-only Live Share management panel. The caller must be an
 * explicitly enabled administrative/editor surface with an authenticated owner
 * and a selected *saved account* original. No production code installs it.
 * A generated href exists only in this closure and is passed directly to the
 * clipboard on an explicit Copy action after revalidating the active grant. */
import { unlockStamp } from '../account/unlock-identity';
import { AccountError, LiveSaveBackAcknowledgementError } from '../account/client';
import { listOwnedLiveCopies, type OwnedLiveCopyPage } from '../account/live-share-discovery';
import { trustedLiveOrigin } from '../account/live-share-transport';
import { continueOwnedLiveShare, createOwnedLiveShare, reissueOwnedLiveShare, revokeOwnedLiveShare, type LiveOwnerAccount, type LiveOwnerResult, type ReviewedLiveGrant } from '../account/live-share-owner';
import { listOwnedLiveHistory, readOwnedLiveHistoryVersion, readConfirmedOriginal, readOwnedLiveRevision, saveReviewedLiveRevisionBack, LiveSaveBackError, type ReviewedLiveRevision } from '../account/live-share-document';
import { LIVE_REVISION_MAX, liveRecord, parseLiveIdentity, sameLiveIdentity, type LiveIdentity } from '../account/live-share-protocol';
import { recoveryVersionContent } from '../editor/version-policy';
import type { StoredVersion, VersionInfo } from '../editor/versions';
import type { PendingOwnerWindow } from '../view/live-owner-window';
import type { LiveMode } from '../view/live-document-session';
import { askConfirmChoice, type ConfirmChoiceOptions } from './confirm-dialog';
import { documentVersionComparison, showOwnedLiveHistoryComparison } from './history-dialog';
import type { AccountDocumentsDeps } from './account-documents';

type OwnerGrant = { identity: LiveIdentity; href: string; role: LiveMode };
type Inspected = { reviewed: ReviewedLiveRevision; role: LiveMode | null };
type InspectedGrant = { reviewed: ReviewedLiveGrant; role: LiveMode | null };
type RecoveryContent = ReturnType<typeof recoveryVersionContent>;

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
  openOwner?: (identity: LiveIdentity, mode: LiveMode, signal: AbortSignal) => Promise<boolean>;
  /** Actual popup reservation must run synchronously in its click event. */
  prepareOwnerWindow?: (options: { enabled: () => boolean; signal: AbortSignal }) => PendingOwnerWindow | undefined;
  confirm?: (options: ConfirmChoiceOptions) => Promise<boolean>;
  history?: typeof showOwnedLiveHistoryComparison;
  clipboard?: (value: string) => Promise<void>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const originalIdValid = (id: string) => /^[A-Za-z0-9_-]{1,64}$/.test(id);

/** The only state returned is the panel and a teardown capability, no secret
 * or account metadata. Tests can use the same buttons with synthetic DOM. */
export function mountLiveOwnerControls(deps: LiveOwnerControlsDeps): { detach: () => void } | undefined {
  if (!deps.enabled() || deps.signal.aborted || !originalIdValid(deps.originalId)) return;
  const ownerUnlock = unlockStamp(deps.account.unlocked);
  if (!ownerUnlock || ownerUnlock.keyId !== deps.expectedKeyId) return;
  let origin: string;
  try { origin = trustedLiveOrigin(deps.origin); } catch { return; }
  let page = deps.initialCopies;
  let identity = deps.initialIdentity && parseLiveIdentity(deps.initialIdentity);
  if (!identity && page?.copies.length === 1) identity = parseLiveIdentity(page.copies[0]);
  if (deps.initialIdentity && !identity) return;
  let archived = page?.copies.some(copy => copy.id === identity?.id && copy.originalDeleted) === true;
  // A listing is a snapshot. Preserve subsequently observed metadata while
  // selecting among its rows, including an unknown/closed grant after a
  // mutation. These are not credentials; launch still verifies the current head.
  let roleHint = page?.copies.find(copy => copy.id === identity?.id)?.role ?? null;
  const observedCopies = new Map<string, { identity: LiveIdentity; role: LiveMode | null; archived: boolean }>();
  let link: OwnerGrant | undefined, detached = false, busy = false;
  const life = new AbortController(), confirm = deps.confirm ?? askConfirmChoice, history = deps.history ?? showOwnedLiveHistoryComparison;
  const clipboard = deps.clipboard ?? (value => navigator.clipboard.writeText(value));
  const now = deps.now ?? Date.now;
  const doc = deps.document;
  const panel = doc.createElement('section'); panel.setAttribute('aria-label', 'Owner Live Share');
  const headline = doc.createElement('h3'); headline.textContent = 'Live Share (owner)';
  const explanation = doc.createElement('p');
  explanation.textContent = 'Share an encrypted working copy of the selected saved account document. The original changes only if you explicitly Save Back. Create makes a separate working copy; other previously created links may remain active. Revoke or reissue invalidates this working copy’s previous link for everyone. Switching copies or pages discards the copyable link in this panel, but does not revoke distributed links.';
  const roleLabel = doc.createElement('label'); roleLabel.textContent = 'Link permission ';
  const role = doc.createElement('select');
  for (const [value, label] of [['view', 'View only'], ['edit', 'Can edit']] as const) {
    const option = doc.createElement('option'); option.value = value; option.textContent = label; role.append(option);
  }
  role.value = 'view'; roleLabel.append(role);
  const copyLabel = doc.createElement('label'); copyLabel.textContent = 'Working copy ';
  const copySelect = doc.createElement('select'); copySelect.setAttribute('aria-label', 'Working copy'); copyLabel.append(copySelect);
  const pageNotice = doc.createElement('p');
  const status = doc.createElement('p'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  status.textContent = 'Links expire in 24 hours. A View or Edit link can be copied only in this owner session.';
  const active = () => !detached && deps.enabled() && !life.signal.aborted && !deps.signal.aborted &&
    unlockStamp(deps.account.unlocked) === ownerUnlock;
  const rememberPresentation = () => {
    // Only a row in this bounded listing can be reselected. Unknown attempted
    // identities outside it need no cache entry (and cannot accumulate here).
    if (identity && page?.copies.some(copy => copy.id === identity?.id)) {
      observedCopies.set(identity.id, { identity: { ...identity }, role: roleHint, archived });
    }
  };
  const forgetGrant = () => {
    link = undefined; roleHint = null; rememberPresentation();
  };
  const remember = (next: LiveIdentity) => { identity = { ...next }; rememberPresentation(); refreshChoices(); };
  function refreshChoices() {
    if (!page) return;
    const option = (value: string, label: string) => {
      const item = doc.createElement('option'); item.value = value; item.textContent = label; return item;
    };
    const choices = [option('', 'New separate working copy')];
    for (const copy of page.copies) {
      const selected = copy.id === identity?.id ? identity : copy;
      choices.push(option(copy.id, `Copy …${copy.id.slice(-8)} · revision ${selected.revision} · ${selected.revision >= LIVE_REVISION_MAX ? 'revision limit · ' : ''}${copy.role ?? (copy.grantPresent ? 'expired' : 'revoked')} at listing · ${copy.continuedFrom ? 'continued from …' + copy.continuedFrom.slice(-8) + ' · ' : ''}${copy.continuedTo ? 'archived; continued as …' + copy.continuedTo.slice(-8) + ' · ' : ''}${copy.originalDeleted ? 'original deleted; permanently archived · ' : ''}${new Date(copy.updatedAt).toISOString()}`));
    }
    if (identity && !page.copies.some(copy => copy.id === identity?.id)) choices.push(option(identity.id, `Current copy …${identity.id.slice(-8)} · revision ${identity.revision}`));
    copySelect.replaceChildren(...choices); copySelect.value = identity?.id ?? '';
    pageNotice.textContent = page.next ? 'More working copies exist. Use Next page to review them.' : 'Last page of this listing. Refresh to discover changes made in other windows.';
  }
  const tell = (text: string) => { if (active()) status.textContent = text; };
  const ensure = () => { if (!active()) throw new Error('Owner controls unavailable'); };
  const selectedRole = (): LiveMode => role.value === 'edit' ? 'edit' : 'view';
  const button = (label: string, action: (opener: HTMLButtonElement) => Promise<void>) => {
    const b = doc.createElement('button'); b.type = 'button'; b.textContent = label;
    b.addEventListener('click', () => {
      if (busy || b.disabled || !active() || unlockStamp(deps.account.use()) !== ownerUnlock) return;
      busy = true; refresh();
      void action(b).catch(() => tell('Could not confirm this owner action. Review the current saved state before trying again.'))
        .finally(() => { busy = false; refresh(); });
    });
    return b;
  };
  async function ask(opener: HTMLElement, title: string, message: string | Node, confirmLabel: string): Promise<boolean> {
    ensure();
    const accepted = await confirm({ title, message, confirmLabel, cancelLabel: 'Cancel', returnFocus: opener, signal: life.signal });
    return accepted && active();
  }
  function knownHead(next: LiveIdentity): boolean {
    return !identity || (next.id === identity.id && next.generation === identity.generation &&
      next.revision >= identity.revision && next.epoch >= identity.epoch && (next.revision !== identity.revision || sameLiveIdentity(next, identity)));
  }
  /** Explicit owner metadata inspection. This cannot be starved by a
   * concurrent content writer changing the exact content revision. */
  async function inspectGrant(): Promise<InspectedGrant> {
    ensure();
    if (!identity) throw new Error('Missing shared identity');
    const expected = { ...identity };
    const raw = liveRecord(await deps.account.client.liveOwnerHead(expected.id, life.signal, active));
    ensure();
    const head = parseLiveIdentity(raw);
    if (!head || !knownHead(head) || raw?.originalId !== deps.originalId ||
        typeof raw.grantPresent !== 'boolean' || (raw.role !== null && raw.role !== 'view' && raw.role !== 'edit') ||
        (!raw.grantPresent && raw.role !== null) || (Object.hasOwn(raw, 'originalDeleted') && raw.originalDeleted !== true) || (raw.originalDeleted === true && raw.grantPresent)) throw new Error('Invalid shared head');
    archived = raw.originalDeleted === true; roleHint = raw.role;
    remember(head);
    if (link && (link.identity.generation !== head.generation || link.identity.epoch !== head.epoch || raw.role !== link.role || !raw.grantPresent)) link = undefined;
    return { reviewed: { identity: head, originalId: deps.originalId, keyId: deps.expectedKeyId, grantPresent: raw.grantPresent, ...(archived ? { originalDeleted: true as const } : {}) }, role: raw.role };
  }
  /** Operations involving content still need the exact authenticated snapshot. */
  async function inspect(): Promise<Inspected> {
    const grant = await inspectGrant();
    const reviewed = await readOwnedLiveRevision(deps.account, grant.reviewed.identity);
    ensure();
    if (reviewed.originalId !== deps.originalId || reviewed.grantPresent !== grant.reviewed.grantPresent || reviewed.originalDeleted !== grant.reviewed.originalDeleted || !sameLiveIdentity(reviewed.identity, grant.reviewed.identity)) throw new Error('Changed shared head');
    return { reviewed, role: grant.role };
  }
  function shareResult(result: LiveOwnerResult, permission: LiveMode, continuedFrom: string | null = null) {
    ensure();
    if (result.kind === 'shared') {
      if (page && !page.copies.some(copy => copy.id === result.identity.id)) page = { ...page, copies: [...page.copies, {
        ...result.identity, originalId: deps.originalId, role: permission, grantPresent: true, expiresAt: now() + DAY_MS, updatedAt: now(), continuedFrom, continuedTo: null,
      }] };
      if (page && continuedFrom) page = { ...page, copies: page.copies.map(copy => copy.id === continuedFrom ? { ...copy, continuedTo: result.identity.id } : copy) };
      archived = false; roleHint = permission; remember(result.identity); link = { identity: { ...result.identity }, href: result.href, role: permission };
      const nextStep = permission === 'edit' && canOpenOwner ? ' To edit with guests, open the owner Edit window below.' : '';
      tell((continuedFrom ? 'New working copy continuation created. The old closed copy and its retained history remain separate. Copy the fresh link explicitly; the original is unchanged.' : `${permission === 'edit' ? 'Edit' : 'View'} link created. Copy it only for recipients you trust. The original is unchanged.`) + nextStep);
    } else if (result.kind === 'unavailable') {
      // No capability is returned on ambiguous acceptance. Preserve only
      // non-secret attempted identity, for explicit owner read/reissue/revoke.
      if (result.attemptedIdentity && !identity) remember(result.attemptedIdentity);
      forgetGrant();
      tell(continuedFrom ? 'Continuation could not be confirmed. The old copy stays closed; a new copy may already exist. Refresh the working-copy list before another action.' : 'Link creation or change could not be confirmed. It may have committed; check the shared state before another action.');
    } else if (result.kind === 'owner-limit') tell('The account has reached its working-copy limit (16). No new copy was created. Keep the latest local copy or explicitly Save Back; existing history is retained.');
    else if (result.kind === 'revision-limit') tell('This copy reached its revision limit. Revoke its link then explicitly continue as a new working copy, or recover/Save Back.');
    else if (result.kind === 'conflict') tell(continuedFrom ? 'Continuation unavailable or already created. Refresh the working copies and review the selected source; nothing was overwritten.' : 'Saved source changed before the action. Check and review it again.');
    else tell('Owner access unavailable. Unlock your account and reopen these controls.');
  }

  const create = button('Create link', async opener => {
    if (identity) return;
    const original = await readConfirmedOriginal(deps.account, deps.originalId); ensure();
    const permission = selectedRole();
    if (!await ask(opener, 'Create Live Share link?', `Create a separate working copy of “${original.content.title}” at saved revision ${original.revision}. Anyone with the link can ${permission === 'edit' ? 'edit' : 'view'} that copy for 24 hours. Other working copies and their links remain unchanged. The original remains unchanged.`, 'Create link')) return;
    shareResult(await createOwnedLiveShare(deps.account, original, '/editor.html', permission, now() + DAY_MS, life.signal, active), permission);
  });
  const check = button('Check shared state', async () => {
    const latest = await inspect();
    if (latest.reviewed.originalDeleted) { tell(`Shared revision ${latest.reviewed.identity.revision}. Original deleted: links permanently revoked. Recover this revision or a retained history version as a separate local document.`); return; }
    tell(`Shared revision ${latest.reviewed.identity.revision}. ${latest.reviewed.identity.revision >= LIVE_REVISION_MAX ? 'Revision limit reached. Revoke the old link before explicitly continuing; local recovery, history and Save Back remain available. ' : ''}${latest.role ? 'Current link: ' + (latest.role === 'edit' ? 'Edit' : 'View') : 'No active link.'}${latest.role && !link && latest.reviewed.identity.revision < LIVE_REVISION_MAX ? ' Reissue to get a new copyable link.' : ''}`);
  });
  const copy = button('Copy link', async () => {
    const grant = link;
    if (!grant) return;
    const latest = await inspect(); ensure();
    if (latest.reviewed.identity.revision >= LIVE_REVISION_MAX) { link = undefined; tell('Revision limit reached. This old link cannot edit; explicitly continue as a new working copy.'); return; }
    if (link !== grant || latest.role !== grant.role || latest.reviewed.identity.epoch !== grant.identity.epoch) {
      tell('This link is no longer active. Reissue a fresh one.'); return;
    }
    const url = new URL(grant.href, origin);
    if (url.origin !== origin || url.pathname !== '/editor.html' || url.search !== '?live=1' || !url.hash.startsWith('#live=1.')) {
      link = undefined; tell('Link could not be verified. Reissue it.'); return;
    }
    // The clipboard is the only destination for the href; never a DOM value.
    ensure(); await clipboard(url.href); ensure();
    tell('Link copied. Anyone holding it has the selected access until expiry or revoke.');
  });
  const revoke = button('Revoke access for everyone', async opener => {
    const latest = await inspectGrant();
    if (!latest.reviewed.grantPresent) { link = undefined; tell('There is no link to revoke.'); return; }
    if (!await ask(opener, 'Revoke all access?', `Stop future access through the selected link (epoch ${latest.reviewed.identity.epoch}). Any edits accepted before revocation remain in the working copy and its history. People may retain content already downloaded. The original remains unchanged.`, 'Revoke access')) return;
    // Never offer an old capability after an unknown mutation.
    forgetGrant();
    const result = await revokeOwnedLiveShare(deps.account, latest.reviewed, life.signal, active); ensure();
    if (result.kind === 'revoked') { remember(result.identity); tell('Link revoked for everyone. The owner retains the shared copy and history.'); }
    else shareResult(result, selectedRole());
  });
  const reissue = button('Reissue / change permission', async opener => {
    const latest = await inspectGrant(), permission = selectedRole();
    if (latest.reviewed.originalDeleted) { tell('The original was deleted; this shared copy cannot be reissued. Recover a separate local copy.'); return; }
    if (latest.reviewed.identity.revision >= LIVE_REVISION_MAX) { tell('Revision limit reached. Revoke this link then explicitly continue as a new working copy.'); return; }
    if (!await ask(opener, 'Replace Live Share link?', `Replace the selected link (epoch ${latest.reviewed.identity.epoch}) with a fresh encryption key and ${permission === 'edit' ? 'Edit' : 'View'} link for 24 hours. An active link will first be revoked for everyone; the replacement uses the latest accepted closed revision. If issuing the new link fails, there may be no active link. The working copy and original binding are preserved.`, 'Reissue link')) return;
    forgetGrant();
    // The Worker deliberately permits reissue only after revoke/expiry. Do
    // not broaden that policy; these are two explicit reviewed CAS actions.
    let reviewed: ReviewedLiveRevision, revoked = false;
    if (latest.role !== null) {
      const result = await revokeOwnedLiveShare(deps.account, latest.reviewed, life.signal, active); ensure();
      if (result.kind !== 'revoked') {
        tell('Could not confirm revocation. No new link was issued; check the shared state first.'); return;
      }
      revoked = true; remember(result.identity);
      try { reviewed = await readOwnedLiveRevision(deps.account, result.identity); ensure(); }
      catch { tell('Old link revoked. The new link was not issued; check the shared state.'); return; }
      if (reviewed.grantPresent || reviewed.originalId !== deps.originalId) {
        tell('Old link revoked. The shared state changed; review it before reissuing.'); return;
      }
    } else {
      reviewed = await readOwnedLiveRevision(deps.account, latest.reviewed.identity); ensure();
      if (reviewed.originalId !== deps.originalId) throw new Error('Changed original binding');
    }
    const result = await reissueOwnedLiveShare(deps.account, reviewed, '/editor.html', permission, now() + DAY_MS, life.signal, active); ensure();
    if (revoked && result.kind !== 'shared') { tell('Old link revoked. New link not confirmed; check the shared state before trying again.'); return; }
    shareResult(result, permission);
  });
  const recoverLatest = button('Keep latest shared revision as local copy', async opener => {
    const latest = await inspect();
    if (!latest.reviewed.originalDeleted && latest.reviewed.identity.revision !== LIVE_REVISION_MAX) { tell('The copy has not reached its revision limit.'); return; }
    if (!await ask(opener, 'Keep latest accepted revision?', 'Save the latest accepted shared text as a separate ordinary local document. This does not include unsent edits in other windows, change shared history or write the private original.', 'Keep local copy')) return;
    const exact = await readOwnedLiveRevision(deps.account, latest.reviewed.identity); ensure();
    if (exact.originalId !== deps.originalId || exact.content.title !== latest.reviewed.content.title || exact.content.text !== latest.reviewed.content.text || exact.content.format !== latest.reviewed.content.format) throw new Error('Changed reviewed source');
    tell(await deps.recover(exact.content, life.signal) ? 'Latest accepted revision saved as a separate local copy.' : 'Could not confirm the local recovery copy. The old shared copy is unchanged.');
  });
  const continuation = button('Continue as a new working copy…', async opener => {
    const latest = await inspect();
    if (latest.reviewed.identity.revision !== LIVE_REVISION_MAX) { tell('The copy has not reached its revision limit.'); return; }
    if (latest.reviewed.originalDeleted) { tell('The original was deleted. Recover a separate local copy.'); return; }
    if (latest.reviewed.grantPresent) { tell('Explicitly revoke the old link before continuing. Its final accepted revision will remain recoverable.'); return; }
    if (page?.copies.find(copy => copy.id === latest.reviewed.identity.id)?.continuedTo) { tell('Already continued as a new working copy. Refresh and select that copy.'); return; }
    const permission = selectedRole(), from = latest.reviewed.identity.id;
    if (!await ask(opener, 'Continue from closed revision limit?', `Start a new working copy at revision 1 from the last accepted revision ${LIVE_REVISION_MAX}, with a fresh ${permission === 'edit' ? 'Edit' : 'View'} link/key for 24 hours. The old closed copy and its retained history stay separate and recoverable; its link remains revoked. Unsaved guest edits are not included. This uses one account working-copy slot; no existing copy or original is overwritten or deleted.`, 'Create continuation')) return;
    link = undefined;
    shareResult(await continueOwnedLiveShare(deps.account, latest.reviewed, '/editor.html', permission, now() + DAY_MS, life.signal, active), permission, from);
  });
  const historyButton = button('Shared history…', async opener => {
    const latest = await inspect();
    const versions = (await listOwnedLiveHistory(deps.account, latest.reviewed.identity.id)).filter(info =>
      info.generation === latest.reviewed.identity.generation && info.revision < latest.reviewed.identity.revision);
    ensure();
    const infoByRevision = new Map(versions.map(info => [info.revision, info]));
    const displayed: VersionInfo[] = versions.map(info => ({ documentId: info.id, revision: info.revision,
      savedAt: info.savedAt, keptAt: info.keptAt, size: info.sealedBytes }));
    const version = await history({ id: latest.reviewed.identity.id, ...latest.reviewed.content, private: false }, displayed,
      async revision => {
        if (!active()) return;
        const info = infoByRevision.get(revision);
        if (!info) return;
        const value = await readOwnedLiveHistoryVersion(deps.account, info); ensure(); return value;
      }, opener, life.signal);
    if (!version || !active()) return;
    // Only the selected exact server-backed version can be recovered.
    const info = infoByRevision.get(version.revision);
    if (!info || version.documentId !== info.id) throw new Error('History selection changed');
    const verified: StoredVersion = await readOwnedLiveHistoryVersion(deps.account, info); ensure();
    if (verified.title !== version.title || verified.text !== version.text || verified.format !== version.format || verified.savedAt !== version.savedAt) {
      tell('Selected history changed while it was being reviewed. No recovery copy was created.'); return;
    }
    tell(await deps.recover(recoveryVersionContent(verified), life.signal) ? 'Version saved as a separate recovery document.' : 'Could not confirm the recovery copy. Shared copy and original are unchanged.');
  });
  const saveBack = button('Save Back to original…', async opener => {
    const latest = await inspect();
    const original = await readConfirmedOriginal(deps.account, deps.originalId); ensure();
    if (original.content.title === latest.reviewed.content.title && original.content.text === latest.reviewed.content.text && original.content.format === latest.reviewed.content.format) {
      tell(`Original already matches published shared revision ${latest.reviewed.identity.revision}. No write needed.`); return;
    }
    const comparison = documentVersionComparison(doc, original.content, latest.reviewed.content);
    const message = doc.createElement('div');
    const detail = doc.createElement('p');
    detail.textContent = `Replace the saved original “${original.content.title}”, revision ${original.revision}, with published shared revision ${latest.reviewed.identity.revision} (“${latest.reviewed.content.title}”). Local unpublished edits are not included. Struck through is original text; underlined is shared text.`;
    const summary = doc.createElement('p'); summary.textContent = comparison.summary;
    const diff = doc.createElement('div'); diff.className = 'history-text'; diff.append(...comparison.nodes);
    message.append(detail, summary, diff);
    if (!comparison.highlighted) {
      const warning = doc.createElement('p');
      warning.textContent = 'These documents are too large for a full highlighted comparison. Here is the beginning of the reviewed shared revision. Cancel if you have not inspected the full document.';
      const sharedPreview = doc.createElement('div'); sharedPreview.className = 'history-text';
      sharedPreview.textContent = latest.reviewed.content.text.slice(0, 100_000);
      message.append(warning, sharedPreview);
    }
    if (!await ask(opener, 'Save reviewed shared revision back?', message, 'Save Back')) return;
    try {
      const revision = await saveReviewedLiveRevisionBack(deps.account, latest.reviewed, original, life.signal, active); ensure();
      tell(`Original saved as revision ${revision}. Only the reviewed shared revision was applied.`);
    } catch (e) {
      if (e instanceof LiveSaveBackAcknowledgementError) tell('Save Back acknowledgement unknown. The original may already be updated; reread it before any new Save Back.');
      else if (e instanceof LiveSaveBackError || (e instanceof AccountError && e.status === 409)) tell('Shared copy or original changed. No stale revision will be retried; review both again.');
      else tell('Could not confirm Save Back. Reread the original before trying again.');
    }
  });
  async function readPage(after?: string) {
    const next = await listOwnedLiveCopies(deps.account, deps.originalId, after, life.signal, active);
    ensure();
    // Switching copies releases the only copyable link; reissue if needed.
    link = undefined; page = next;
    // This is a newly fetched listing, not a return to its previous snapshot.
    observedCopies.clear();
    const selected = next.copies.length === 1 ? next.copies[0] : undefined;
    identity = selected && parseLiveIdentity(selected);
    archived = selected?.originalDeleted === true; roleHint = selected?.role ?? null;
    refreshChoices();
    tell(next.copies.length ? 'Select a working copy to review its current state. Existing links are not recreated or revoked by discovery.' : 'No working copies on this page. Refresh or create a separate copy.');
  }
  const firstPage = button('Refresh / first page', async () => { await readPage(); });
  const nextPage = button('Next page', async () => { if (page?.next) await readPage(page.next); });
  copySelect.addEventListener('change', () => {
    if (!active() || busy || !page) return;
    const selected = page.copies.find(copy => copy.id === copySelect.value);
    if (copySelect.value && !selected) { refreshChoices(); return; }
    const next = selected && parseLiveIdentity(selected);
    if (identity?.id !== next?.id) link = undefined;
    // A confirmed mutation/inspection can supersede the listed head. Never
    // resurrect an outdated role, archived flag or revision limit by reselecting.
    const observed = next && observedCopies.get(next.id);
    const current = observed && observed.identity.generation === next?.generation ? observed : undefined;
    identity = current ? { ...current.identity } : next;
    roleHint = current ? current.role : selected?.role ?? null;
    archived = current ? current.archived : selected?.originalDeleted === true;
    refreshChoices(); refresh();
    tell(identity ? 'Working copy selected. Check its current shared state before making changes.' +
      (roleHint === 'edit' && canOpenOwner && !archived && identity.revision < LIVE_REVISION_MAX ? ' To edit with guests, open the owner Edit window below.' : '') : 'New separate working copy selected. Existing links remain unchanged.');
  });
  async function launchOwner(mode: LiveMode) {
    const reserved = deps.prepareOwnerWindow?.({ enabled: active, signal: life.signal });
    if (deps.prepareOwnerWindow && !reserved) { tell('Owner window could not be opened. Allow the popup and try again.'); return; }
    let delivered = false;
    try {
      const current = await inspect(); ensure();
      if (!current.role) { tell('The link is closed or expired. Reissue it before opening an active owner window.'); return; }
      if (reserved) {
        delivered = await reserved.handoff({ identity: current.reviewed.identity, originalId: deps.originalId, keyId: deps.expectedKeyId, mode });
        tell(delivered ? 'Owner window ready. Sign in and unlock independently there; the shared document is not open yet.' : 'Owner window handoff could not be confirmed. Try again.');
      } else if (deps.openOwner) {
        delivered = await deps.openOwner(current.reviewed.identity, mode, life.signal);
        tell(delivered ? `Owner ${mode === 'edit' ? 'Edit' : 'View'} window opened.` : 'Owner window could not be opened.');
      }
    } finally { if (!delivered) reserved?.cancel(); }
  }
  const ownerEdit = button('Open owner Edit window', () => launchOwner('edit'));
  const ownerView = button('Open owner View window', () => launchOwner('view'));
  const canOpenOwner = !!(deps.openOwner || deps.prepareOwnerWindow);
  ownerEdit.hidden = ownerView.hidden = !canOpenOwner;
  const ownerWindows = doc.createElement('div'); ownerWindows.className = 'live-owner-windows';
  ownerWindows.setAttribute('role', 'group'); ownerWindows.setAttribute('aria-label', 'Open the shared working copy');
  const windowHeading = doc.createElement('h4');
  const windowHelp = doc.createElement('p');
  const unlockHelp = 'A new owner window may ask you to sign in again and requires its own unlock.';
  const windowActions = doc.createElement('div'); windowActions.className = 'live-owner-window-actions';
  windowActions.append(ownerEdit, ownerView);
  ownerWindows.append(windowHeading, windowHelp, windowActions);
  const all = [create, check, copy, revoke, reissue, recoverLatest, continuation, historyButton, saveBack, ownerEdit, ownerView, firstPage, nextPage];
  function refresh() {
    const blocked = busy || !active();
    for (const control of all) control.disabled = blocked;
    create.disabled ||= !!identity;
    check.disabled ||= !identity;
    const capped = identity?.revision === LIVE_REVISION_MAX;
    copy.disabled ||= !link || capped;
    revoke.disabled ||= !identity || archived; reissue.disabled ||= !identity || capped || archived;
    recoverLatest.hidden = !capped && !archived; continuation.hidden = !capped || archived; recoverLatest.disabled ||= !capped && !archived; continuation.disabled ||= !capped || archived;
    if (identity && page?.copies.find(copy => copy.id === identity?.id)?.continuedTo) continuation.disabled = true;
    historyButton.disabled ||= !identity; saveBack.disabled ||= !identity || archived;
    ownerEdit.disabled ||= !identity || !canOpenOwner || capped || archived; ownerView.disabled ||= !identity || !canOpenOwner || archived;
    ownerWindows.hidden = !canOpenOwner || !identity;
    const recommendEdit = !!identity && canOpenOwner && roleHint === 'edit' && !capped && !archived;
    windowHeading.textContent = recommendEdit ? 'Next: edit the shared working copy' : 'Open the shared working copy';
    windowHelp.textContent = archived
      ? 'The original was deleted and this working copy is archived. Recover a separate local copy instead.'
      : capped
        ? 'The copy reached its revision limit. Owner Edit is unavailable; review the accepted copy in View if the link is active, or recover a local copy. ' + unlockHelp
        : roleHint === null
          ? 'An active link is required to open an owner window. Check shared state or reissue a closed link first. ' + unlockHelp
          : 'To sync with guests, edit in the owner Edit window, not the private original editor. Apply shared edits to the original only through explicit Save Back. ' +
            (roleHint === 'view' ? 'Guests with a View link can follow edits, but cannot edit. ' : '') + unlockHelp;
    ownerEdit.className = recommendEdit ? 'live-owner-primary' : '';
    role.disabled = blocked; copySelect.disabled = blocked;
    firstPage.hidden = nextPage.hidden = copyLabel.hidden = pageNotice.hidden = !page;
    firstPage.disabled ||= !page; nextPage.disabled ||= !page?.next;
    copy.textContent = link ? 'Copy ' + (link.role === 'edit' ? 'Edit' : 'View') + ' link' : 'Copy link';
  }
  const close = doc.createElement('button'); close.type = 'button'; close.textContent = 'Close owner controls';
  close.addEventListener('click', () => { detach(); if (deps.returnFocus?.isConnected) deps.returnFocus.focus({ preventScroll: true }); });
  panel.append(headline, explanation, roleLabel, copyLabel, pageNotice, status,
    create, copy, ownerWindows, check, revoke, reissue, recoverLatest, continuation, historyButton, saveBack, firstPage, nextPage, close);
  const detach = () => {
    if (detached) return;
    detached = true; link = undefined; identity = undefined; observedCopies.clear(); life.abort();
    deps.signal.removeEventListener('abort', detach); unsubscribe(); panel.replaceChildren(); panel.remove();
  };
  const unsubscribe = deps.account.onChange(state => {
    if (state.kind !== 'unlocked' || unlockStamp(deps.account.unlocked) !== ownerUnlock) detach();
  });
  deps.signal.addEventListener('abort', detach, { once: true });
  if (!active()) { detach(); return; }
  deps.container.append(panel); refreshChoices(); refresh();
  return { detach };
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
