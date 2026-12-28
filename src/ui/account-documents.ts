/**
 * Documents → Save to account and Open from account… (#435), for one document at a time. The
 * account itself lives on the page that owns Settings (the host page, or the single editor);
 * this window reaches it through `AccountDocumentsApi`, whose results are plain data.
 *
 * Save writes the shown title and text on top of the revision this browser last saved or
 * opened, so a newer save from another device is shown as a choice, never overwritten
 * silently. Open makes a new local document from the account copy and remembers the link, so
 * saving it later continues from that revision. The same list deletes account documents (#593);
 * documents on this device are never touched.
 */
import type { AccountDocumentContent, AccountDocumentsApi, DeleteResult, ListResult, OpenResult, SaveResult } from '../account/documents';
import { askConfirmChoice } from './confirm-dialog';

export interface AccountDocumentsDeps {
  /** The owning page's account documents, or null when accounts are not available there. */
  api: () => AccountDocumentsApi | null;
  /** The document shown here, or undefined when there is none to save (loading, read-only). */
  current: () => { localId: string; content: AccountDocumentContent } | undefined;
  /**
   * Saves the content as a new local document and tries to open it here. `opened` is false when
   * the person kept editing the shown document; `conflict` when switching left a conflict notice.
   */
  createDocument: (content: AccountDocumentContent) => Promise<{ id: string; opened: boolean; conflict: boolean } | undefined>;
  /** Shows Settings → Account, where the person signs in and unlocks. */
  openAccountSettings: (returnFocus: HTMLElement) => void;
  announce: (text: string, options?: { keepConflict?: boolean }) => void;
  returnFocus: () => HTMLElement;
  /** Disabled by default. Only an explicitly supplied owner surface may add
   * Live Share management to the authenticated saved-document picker. */
  liveShare?: { enabled: () => boolean; manage: (selection: { id: string; keyId: string }, returnFocus: HTMLElement) => Promise<boolean> };
}

const NEEDS_UNLOCK = 'Sign in and unlock your account in Settings → Account first.';
/** Why the account may answer with an older copy (#446) when nothing is wrong. */
const RESTORED = 'This can happen when the account service was restored from a backup.';
const TOO_MANY_REQUESTS = 'Too many account requests in a short time. Wait a minute and try again.';

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** What to tell the person after a save that did not succeed and was not resolved by a choice. */
function saveProblem(result: Exclude<SaveResult, { ok: true }>): string {
  switch (result.reason) {
    case 'locked':
      return NEEDS_UNLOCK;
    case 'quota':
      return result.usedBytes !== null && result.quotaBytes !== null
        ? `Not saved: your account storage is full (${formatBytes(result.usedBytes)} of ${formatBytes(result.quotaBytes)} used).`
        : 'Not saved: your account storage is full.';
    case 'too_large':
      return 'Not saved: this document is too large to keep in the account. Export it as a file instead.';
    case 'document_limit':
      if (result.deletedIncluded) return `Not saved: your account has reached its document history limit${result.documentLimit !== null ? ` (the limit is ${result.documentLimit})` : ''}, including deleted documents. Deleting a document will not make room for a new one. Documents already in the account can still be saved. Export this one as a file instead.`;
      return `Not saved: your account cannot hold any more documents${result.documentLimit !== null ? ` (the limit is ${result.documentLimit})` : ''}. Documents already in it can still be saved. Delete one you no longer need in Open from account… to make room, or export this one as a file instead.`;
    case 'rate_limited':
      return `Not saved to your account. ${TOO_MANY_REQUESTS}`;
    case 'conflict':
      return result.current === null
        ? 'Not saved: this document was deleted from your account. Choose Save to account again to decide.'
        : 'Not saved: the account copy changed. Try again.';
    case 'failed':
      return 'Not saved to your account: the account service could not be reached. Try again.';
  }
}

/** What to ask when the account copy is not the one this device last saved or opened. */
function conflictQuestion({ current, seen }: Extract<SaveResult, { reason: 'conflict' }>): { title: string; message: string; confirmLabel: string } {
  if (current === null) {
    return { title: 'Deleted from your account', message: 'This document was deleted from your account after this device last saved it. Save it to your account again?', confirmLabel: 'Save again' };
  }
  const what =
    seen === undefined
      ? 'The copy in your account was saved from another device after this device last saved or opened it.'
      : `The copy in your account (revision ${current}) is older than the one this device last saw there (revision ${seen}). ${RESTORED}`;
  return {
    title: seen === undefined ? 'Account copy changed' : 'Account copy is older',
    message: `${what} Replace it with the document shown here? To keep both, cancel, open the account copy with Open from account…, and compare.`,
    confirmLabel: 'Replace account copy',
  };
}

type ListedDocument = Extract<ListResult, { ok: true }>['docs'][number];
type ListControl = 'open' | 'delete' | 'live';

const LIST_PROBLEMS: Record<Extract<ListResult, { ok: false }>['reason'], string> = { locked: NEEDS_UNLOCK, rate_limited: TOO_MANY_REQUESTS, failed: 'Could not list your account documents. Try again.' };

const DELETED = 'Deleted from your account.';
const DELETE_PROBLEMS: Record<Extract<DeleteResult, { ok: false }>['reason'], string> = {
  locked: NEEDS_UNLOCK,
  conflict: 'Not deleted: this document was saved from another device. Check it and try again.',
  missing: 'This document was already deleted.',
  rate_limited: TOO_MANY_REQUESTS,
  failed: 'Could not delete the account document. Try again.',
};

const titleOf = (doc: { title: string }): string => doc.title || 'Untitled document';

/** Beside a listed document that is older than this device saw it. */
const staleNote = ({ stale }: ListedDocument): string => (!stale ? '' : stale.deleted ? ' · This device deleted it from your account' : ' · Older than the copy this device saw');

/** Asks before opening a copy that is older than this device saw it (#446). */
function openAnyway({ content, revision }: Extract<OpenResult, { ok: true }>, stale: NonNullable<ListedDocument['stale']>, returnFocus: HTMLElement): Promise<boolean> {
  const what = stale.deleted
    ? `This device deleted “${titleOf(content)}” from your account, but your account returned it (revision ${revision}; deleted at ${stale.seen}).`
    : `Your account returned an older version of “${titleOf(content)}” (revision ${revision}; this device saw ${stale.seen}).`;
  return askConfirmChoice({
    title: stale.deleted ? 'Deleted account copy' : 'Older account copy',
    message: `${what} ${RESTORED} Open it anyway? It opens as a new document, and nothing here is replaced.`,
    confirmLabel: 'Open anyway',
    cancelLabel: 'Cancel',
    returnFocus,
  });
}

/**
 * Lists the account's documents; resolves with the chosen one and what to do with it, or
 * undefined when closed. `notice` says how a delete ended, and `focus` is the control to start
 * on; without it, or when it is gone, the first document is focused.
 */
function chooseAccountDocument(
  docs: ListedDocument[],
  usage: string,
  returnFocus: HTMLElement,
  notice: string,
  focus?: { id: string; control: ListControl },
  liveShare = false,
): Promise<{ doc: ListedDocument; control: ListControl } | undefined> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.id = 'account-open-dialog';
    dialog.className = 'template-dialog';
    dialog.setAttribute('aria-labelledby', 'account-open-title');
    const title = Object.assign(document.createElement('h2'), { id: 'account-open-title', textContent: 'Open from account' });
    const note = Object.assign(document.createElement('p'), { className: 'setting-note', textContent: `Opens a copy here as a new document. ${usage}` });
    const list = Object.assign(document.createElement('ul'), { className: 'template-list' });
    let chosen: { doc: ListedDocument; control: ListControl } | undefined;
    let focused: HTMLButtonElement | undefined;
    const choose = (control: ListControl, button: HTMLButtonElement, doc: ListedDocument) => {
      button.addEventListener('click', () => {
        chosen = { doc, control };
        dialog.close();
      });
      if (focus?.id === doc.id && focus.control === control) focused = button;
    };
    for (const doc of docs) {
      const choice = Object.assign(document.createElement('button'), { type: 'button', className: 'template-choice' });
      const name = Object.assign(document.createElement('strong'), { textContent: titleOf(doc) });
      const detail = Object.assign(document.createElement('span'), { textContent: `Saved ${new Date(doc.updatedAt).toLocaleString()} · ${formatBytes(doc.size)}${staleNote(doc)}` });
      choice.append(name, detail);
      choose('open', choice, doc);
      const remove = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Delete…' });
      remove.setAttribute('aria-label', `Delete “${titleOf(doc)}” from your account`);
      choose('delete', remove, doc);
      const item = Object.assign(document.createElement('li'), { className: 'account-document' });
      item.append(choice, remove);
      if (liveShare && !doc.stale) {
        const live = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Live Share…' });
        live.setAttribute('aria-label', `Manage Live Share for “${titleOf(doc)}”`);
        choose('live', live, doc); item.append(live);
      }
      list.append(item);
    }
    if (docs.length === 0) list.append(Object.assign(document.createElement('li'), { textContent: 'No documents in your account. Use Save to account to add this one.' }));
    const cancel = Object.assign(document.createElement('button'), { type: 'button', id: 'account-open-cancel', textContent: 'Cancel' });
    cancel.addEventListener('click', () => dialog.close());
    const actions = Object.assign(document.createElement('div'), { className: 'template-actions' });
    actions.append(cancel);
    dialog.append(title);
    if (notice) {
      // The page's status line is out of reach behind this modal; as its description, the result
      // is read when the dialog opens.
      dialog.append(Object.assign(document.createElement('p'), { id: 'account-open-notice', textContent: notice }));
      dialog.setAttribute('aria-describedby', 'account-open-notice');
    }
    dialog.append(note, list, actions);
    dialog.addEventListener('keydown', (event) => event.stopPropagation());
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        resolve(chosen);
        if (returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
      },
      { once: true },
    );
    document.body.append(dialog);
    dialog.showModal();
    (focused ?? list.querySelector<HTMLButtonElement>('button') ?? cancel).focus();
  });
}

/**
 * Documents groups (#459): Save to account ends “This document”; Open from account… starts the
 * Shared group, above Shared with me, whose heading then names the account too.
 */
export function setupAccountDocuments(deps: AccountDocumentsDeps, slots: { document: Element | null; shared: Element | null } = {
  document: document.querySelector('#doc-group-document'),
  shared: document.querySelector('#doc-group-shared-title'),
}): void {
  if (!slots.document || !slots.shared) return;
  const save = Object.assign(document.createElement('button'), { id: 'account-save', type: 'button', textContent: 'Save to account' });
  const open = Object.assign(document.createElement('button'), { id: 'account-open', type: 'button', textContent: 'Open from account…' });
  slots.document.append(save);
  slots.shared.after(open);
  slots.shared.textContent = 'Account & shared';

  const unlocked = (opener: HTMLElement): AccountDocumentsApi | null => {
    const api = deps.api();
    if (api?.ready()) return api;
    deps.announce(NEEDS_UNLOCK);
    deps.openAccountSettings(opener);
    return null;
  };

  let busy = false;
  const once = (control: HTMLButtonElement, action: () => Promise<void>) => {
    control.addEventListener('click', () => {
      if (busy) return;
      busy = true;
      save.disabled = open.disabled = true;
      void action().finally(() => {
        busy = false;
        save.disabled = open.disabled = false;
      });
    });
  };

  once(save, async () => {
    const opener = deps.returnFocus();
    const api = unlocked(opener);
    const shown = deps.current();
    if (!api) return;
    if (!shown) return deps.announce('There is no saved document here to save to your account.');
    let result = await api.save(shown.localId, shown.content);
    if (!result.ok && result.reason === 'conflict') {
      const deleted = result.current === null;
      const replace = await askConfirmChoice({ ...conflictQuestion(result), cancelLabel: 'Cancel', returnFocus: opener });
      if (!replace) return deps.announce('Not saved to your account.');
      const base = { revision: result.current ?? result.deletedRevision ?? 0, keyId: result.keyId };
      result = await api.save(shown.localId, shown.content, deleted ? base : { ...base, replace: true });
    }
    deps.announce(result.ok ? 'Saved to your account, encrypted.' : saveProblem(result));
  });

  once(open, async () => {
    const opener = deps.returnFocus();
    const api = unlocked(opener);
    if (!api) return;
    let listed = await api.list();
    let notice = '';
    let focus: { id: string; control: ListControl } | undefined;
    // The list closes for the question, which would open beneath it, and comes back after it.
    for (;;) {
      if (!listed.ok) return deps.announce(notice || LIST_PROBLEMS[listed.reason]);
      const usage = listed.quotaBytes === null ? `${formatBytes(listed.usedBytes)} used.` : `${formatBytes(listed.usedBytes)} of ${formatBytes(listed.quotaBytes)} used.`;
      const docs = [...listed.docs].sort((a, b) => b.updatedAt - a.updatedAt);
      // A declined choice can resume before the confirmation queue opens its next question.
      // Let that queue settle before deciding whether the native list may take modal focus.
      await new Promise<void>(done => setTimeout(done, 0));
      // Leaving may ask its own question while the list loads; the list would cover it.
      if (document.querySelector('.confirm-backdrop')) {
        if (notice) deps.announce(notice);
        return;
      }
      const chosen = await chooseAccountDocument(docs, usage, opener, notice, focus, listed.liveShareAvailable === true && deps.liveShare?.enabled() === true);
      if (!chosen) return;
      const { doc, control } = chosen;
      if (control === 'live') {
        // Selection carries the key id from this exact account listing. The
        // injected owner panel rechecks it against the unlocked account.
        if (listed.liveShareAvailable !== true || !deps.liveShare?.enabled() || !api.ready() || doc.stale) return deps.announce(NEEDS_UNLOCK);
        if (!await deps.liveShare.manage({ id: doc.id, keyId: listed.keyId }, opener)) deps.announce('Live Share owner controls unavailable. Reopen the current account document list.');
        return;
      }
      if (control === 'open') {
        const opened = await api.open(doc.id);
        if (!opened.ok || !opened.stale || (await openAnyway(opened, opened.stale, opener))) return createCopy(api, opened);
        notice = '';
        focus = { id: doc.id, control: 'open' };
        continue;
      }
      const confirmed = await askConfirmChoice({
        title: `Delete “${titleOf(doc)}” from your account?`,
        message: 'This removes it from the account for all your devices. Copies saved on your devices stay.' +
          (import.meta.env.VITE_LIVE_SHARE === '1' || listed.liveShareAvailable === true
            ? ' Its Live Share links are permanently revoked; encrypted working copies and history are retained. Recover any needed shared versions before deleting.' : ''),
        confirmLabel: 'Delete',
        cancelLabel: 'Keep',
        returnFocus: opener,
      });
      if (!confirmed) {
        notice = '';
        focus = { id: doc.id, control: 'delete' };
        continue;
      }
      const deleted = await api.delete(doc.id, doc.revision, listed.keyId);
      notice = deleted.ok ? DELETED : DELETE_PROBLEMS[deleted.reason];
      // Listing again would be refused for the same reason.
      if (!deleted.ok && (deleted.reason === 'locked' || deleted.reason === 'rate_limited')) return deps.announce(notice);
      listed = await api.list();
      const stays = listed.ok && listed.docs.some((entry) => entry.id === doc.id);
      // Deleted after all: only the answer was lost.
      if (listed.ok && !stays && !deleted.ok && deleted.reason === 'failed') notice = DELETED;
      const at = docs.indexOf(doc);
      const next = stays ? doc : (docs[at + 1] ?? docs[at - 1]);
      focus = next && { id: next.id, control: 'open' };
    }
  });

  const createCopy = async (api: AccountDocumentsApi, opened: OpenResult): Promise<void> => {
    if (!opened.ok) {
      const problems = {
        locked: NEEDS_UNLOCK,
        missing: 'That document is no longer in your account.',
        unreadable: 'That account document could not be decrypted with this account’s key.',
        rate_limited: TOO_MANY_REQUESTS,
        failed: 'Could not open the account document. Try again.',
      };
      return deps.announce(problems[opened.reason]);
    }
    let created: Awaited<ReturnType<AccountDocumentsDeps['createDocument']>>;
    try {
      created = await deps.createDocument(opened.content);
    } catch {
      return deps.announce('Could not open the account document here: browser storage cannot be used.');
    }
    if (!created) return deps.announce('Could not open the account document here.');
    // The copy is saved in Documents either way, so it is linked either way.
    api.link(created.id, opened.id, opened.revision, opened.keyId);
    if (opened.stale) api.acceptStale(opened.id, opened.revision, opened.keyId);
    deps.announce(
      created.opened ? `Opened a copy of “${opened.content.title}” from your account.` : `A copy of “${opened.content.title}” from your account was saved in Documents; current text was kept.`,
      { keepConflict: created.conflict },
    );
  };
}
