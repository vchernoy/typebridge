/**
 * Documents → Save to account and Open from account… (#435), for one document at a time. The
 * account itself lives on the page that owns Settings (the host page, or the single editor);
 * this window reaches it through `AccountDocumentsApi`, whose results are plain data.
 *
 * Save writes the shown title and text on top of the revision this browser last saved or
 * opened, so a newer save from another device is shown as a choice, never overwritten
 * silently. Open makes a new local document from the account copy and remembers the link, so
 * saving it later continues from that revision.
 */
import type { AccountDocumentContent, AccountDocumentsApi, SaveResult } from '../account/documents';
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
}

const NEEDS_UNLOCK = 'Sign in and unlock your account in Settings → Account first.';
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
      return `Not saved: your account cannot hold any more documents${result.documentLimit !== null ? ` (the limit is ${result.documentLimit})` : ''}. Documents already in it can still be saved. Export this one as a file instead.`;
    case 'rate_limited':
      return `Not saved to your account. ${TOO_MANY_REQUESTS}`;
    case 'conflict':
      return 'Not saved: the account copy changed. Try again.';
    case 'failed':
      return 'Not saved to your account: the account service could not be reached. Try again.';
  }
}

/** Lists the account's documents; resolves with the chosen id, or undefined when closed. */
function chooseAccountDocument(docs: { id: string; title: string; updatedAt: number; size: number }[], usage: string, returnFocus: HTMLElement): Promise<string | undefined> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.id = 'account-open-dialog';
    dialog.className = 'template-dialog';
    dialog.setAttribute('aria-labelledby', 'account-open-title');
    const title = Object.assign(document.createElement('h2'), { id: 'account-open-title', textContent: 'Open from account' });
    const note = Object.assign(document.createElement('p'), { className: 'setting-note', textContent: `Opens a copy here as a new document. ${usage}` });
    const list = Object.assign(document.createElement('ul'), { className: 'template-list' });
    let chosen: string | undefined;
    for (const doc of [...docs].sort((a, b) => b.updatedAt - a.updatedAt)) {
      const choice = Object.assign(document.createElement('button'), { type: 'button', className: 'template-choice' });
      const name = Object.assign(document.createElement('strong'), { textContent: doc.title || 'Untitled document' });
      const detail = Object.assign(document.createElement('span'), { textContent: `Saved ${new Date(doc.updatedAt).toLocaleString()} · ${formatBytes(doc.size)}` });
      choice.append(name, detail);
      choice.addEventListener('click', () => {
        chosen = doc.id;
        dialog.close();
      });
      const item = document.createElement('li');
      item.append(choice);
      list.append(item);
    }
    if (docs.length === 0) list.append(Object.assign(document.createElement('li'), { textContent: 'No documents in your account yet. Use Save to account to add this one.' }));
    const cancel = Object.assign(document.createElement('button'), { type: 'button', id: 'account-open-cancel', textContent: 'Cancel' });
    cancel.addEventListener('click', () => dialog.close());
    const actions = Object.assign(document.createElement('div'), { className: 'template-actions' });
    actions.append(cancel);
    dialog.append(title, note, list, actions);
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
    (list.querySelector<HTMLButtonElement>('button') ?? cancel).focus();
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
      const replace = await askConfirmChoice({
        title: deleted ? 'Deleted from your account' : 'Account copy changed',
        message: deleted
          ? 'This document was deleted from your account after this device last saved it. Save it to your account again?'
          : 'The copy in your account was saved from another device after this device last saved or opened it. Replace it with the document shown here? To keep both, cancel, open the account copy with Open from account…, and compare.',
        confirmLabel: deleted ? 'Save again' : 'Replace account copy',
        cancelLabel: 'Cancel',
        returnFocus: opener,
      });
      if (!replace) return deps.announce('Not saved to your account.');
      result = await api.save(shown.localId, shown.content, { revision: result.current ?? result.deletedRevision ?? 0, keyId: result.keyId });
    }
    deps.announce(result.ok ? 'Saved to your account, encrypted.' : saveProblem(result));
  });

  once(open, async () => {
    const opener = deps.returnFocus();
    const api = unlocked(opener);
    if (!api) return;
    const listed = await api.list();
    if (!listed.ok) {
      const problems = { locked: NEEDS_UNLOCK, rate_limited: TOO_MANY_REQUESTS, failed: 'Could not list your account documents. Try again.' };
      return deps.announce(problems[listed.reason]);
    }
    const usage = listed.quotaBytes === null ? `${formatBytes(listed.usedBytes)} used.` : `${formatBytes(listed.usedBytes)} of ${formatBytes(listed.quotaBytes)} used.`;
    const chosen = await chooseAccountDocument(listed.docs, usage, opener);
    if (!chosen) return;
    const opened = await api.open(chosen);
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
    deps.announce(
      created.opened ? `Opened a copy of “${opened.content.title}” from your account.` : `A copy of “${opened.content.title}” from your account was saved in Documents; current text was kept.`,
      { keepConflict: created.conflict },
    );
  });
}
