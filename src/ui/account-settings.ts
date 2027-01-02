/**
 * Settings → Account (#435): sign in to the optional, invite-only account, set up its
 * encryption, and unlock it on this page. Shown only in builds with an account API and a
 * sign-in service. Every request to the server follows something the person did here.
 *
 * Set-up shows the recovery code before anything is stored, so a person who closes the dialog
 * has stored nothing they cannot open. The master key stays in this page's memory.
 */
import { AccountLockedError, pageAccountOrNull, type Account, type AccountState } from '../account/account';
import { WrongKeyError, type UnlockMethod } from '../account/keys';
import { AlreadySetUpError, LiveSharePresentError, UnreadableDocumentError, type UnlockProof } from '../account/session';
import { PasskeyCancelledError, PasskeyUnsupportedError } from '../account/passkey';
import { askConfirmChoice } from './confirm-dialog';
import { button, el, errorLine, field } from './account-fields';
import { accountDocuments } from '../account/documents';
import { exposeHostPageApi } from '../view/embed-api';

export const ACCOUNT_ABOUT_TEXT =
  'Optional. Keep encrypted copies of documents in your account to open them on your other devices. Documents are encrypted in this browser with a key only you hold; the server stores only what it cannot read. Accounts are invite-only for now.';
const RECOVERY_TEXT =
  'This recovery code unlocks your account’s encrypted documents. Save it somewhere safe, such as a password manager. It is shown only now, and nobody, including TypeBridge, can recover your documents without it or another unlock method you add.';
/** A new recovery code replaces the master key (#447). */
const RECOVERY_REPLACEMENT_TEXT =
  'The new code comes with a new encryption key for your account. The old code stops working, even with a copy of your encrypted keys, and so do your passkey and passphrase: add the passkey again afterwards. Your other devices must unlock again with the new code. Someone with the old code, passkey or passphrase who copied your encrypted data before now may still read your documents as they were then, but nothing you save from now on.';
/** What replacing or removing a passkey or passphrase does not do (#447): the master key stays the same. */
const NOT_REVOKED_TEXT =
  'Someone who kept the old one and a copy of your encrypted keys can still read your documents, including future saves. To revoke that access, choose New recovery code… afterwards.';
/** Why adding or replacing a passkey asks for an existing unlock method (#448). */
const PROOF_TEXT = 'For safety, this page cannot copy your unlocked encryption key. To set up a passkey, it needs your recovery code once.';
const PROOF_WITH_PASSKEY_TEXT = 'For safety, this page cannot copy your unlocked encryption key. To set up a new passkey, it needs your recovery code or your current passkey once.';
const SET_UP_TEXT = 'Encryption is set up and unlocked on this page.';
const ALREADY_SET_UP_TEXT = 'This account is already set up. Unlock it with its recovery code.';
const UNLOCKED_TEXT = 'Unlocked on this page until you lock it, close the page, or do not use your account for an hour.';
const PASSPHRASE_MIN = 12;
const METHOD_LABELS: Record<UnlockMethod, string> = {
  'recovery-code': 'Recovery code',
  passphrase: 'Passphrase',
  'passkey-prf': 'Passkey',
};

/** Shows a recovery code with a Copy button; resolves true once the person says they saved it. */
async function showRecoveryCode(code: string, title: string, returnFocus: HTMLElement, warning?: string): Promise<boolean> {
  const output = el('input', { id: 'account-recovery-code', type: 'text', readOnly: true, value: code, spellcheck: false });
  output.setAttribute('aria-label', 'Recovery code');
  const status = el('p');
  status.setAttribute('role', 'status');
  const copy = button('account-recovery-copy', 'Copy code', () => {
    void navigator.clipboard.writeText(code).then(
      () => (status.textContent = 'Recovery code copied.'),
      () => {
        output.focus();
        output.select();
        status.textContent = 'Copy unavailable. The code is selected; use your device’s copy command.';
      },
    );
  });
  const row = el('div', { className: 'share-link-row' }, output, copy);
  const content = el('div', { className: 'account-dialog' }, el('p', { textContent: RECOVERY_TEXT }), row, status);
  if (warning) content.prepend(el('p', { textContent: warning }));
  return askConfirmChoice({ title, message: content, confirmLabel: 'I saved this code', cancelLabel: 'Cancel', returnFocus });
}

/** Adds Settings → Account for this page's account. */
export function installAccountSettings(): void {
  const account = pageAccountOrNull();
  setupAccountSettings(account);
  // Documents → Save to account in this page and its editor windows use this page's account.
  if (account) {
    const documents = accountDocuments(account);
    // Share → Short link in this page and its editor windows: expiries the plan allows (#435).
    const shortLinks = { expiries: () => account.shortLinkExpiries(), token: () => account.sessionToken() };
    exposeHostPageApi({ __typebridgeAccountDocuments: () => documents, __typebridgeShortLinkAccount: () => shortLinks });
    if (import.meta.env.VITE_LIVE_SHARE === '1') {
      void import('./live-owner-production').then(({ installLiveOwnerPicker }) => installLiveOwnerPicker(account));
    }
  }
}

export function setupAccountSettings(account: Account | null, panel: HTMLElement | null = document.querySelector('#settings-panel')): void {
  if (!account || !panel) return;
  const heading = el('h3', { id: 'settings-account-title', textContent: 'Account', tabIndex: -1 });
  const group = el('div', { id: 'settings-account', className: 'settings-group' });
  group.setAttribute('role', 'group');
  group.setAttribute('aria-labelledby', heading.id);
  const about = el('p', { className: 'setting-note', textContent: ACCOUNT_ABOUT_TEXT });
  const summary = el('p', { id: 'account-summary' });
  const actions = el('div', { className: 'account-actions' });
  const status = el('p', { id: 'account-status' });
  status.setAttribute('role', 'status');
  group.append(heading, about, summary, actions, status);
  // First in the panel after its header: it holds the account's sign-in, not a preference.
  const head = panel.querySelector('.settings-head');
  if (head) head.after(group);
  else panel.prepend(group);

  let busy = false;
  /** Runs one action at a time; reports failures in the status line, never the entered text. */
  const run = (opener: HTMLElement, action: () => Promise<string | void>) => {
    if (busy) return;
    busy = true;
    for (const control of actions.querySelectorAll('button')) control.disabled = true;
    status.textContent = '';
    void action()
      .then((message) => {
        if (message) status.textContent = message;
      })
      .catch(async (error: unknown) => {
        status.textContent = describeError(error);
        if ((error as { status?: unknown }).status === 401) await account.signOut();
      })
      .finally(() => {
        busy = false;
        render(account.state);
        const again = opener.id ? group.querySelector<HTMLElement>(`#${opener.id}`) : null;
        if (document.activeElement === document.body || !document.activeElement) (again ?? group.querySelector<HTMLElement>('button'))?.focus({ preventScroll: true });
      });
  };

  /** Ends the sign-in service's session too, as `run` does on a 401: signing in again would otherwise reuse it. */
  const expired = async () => {
    await account.signOut();
    return 'Your sign-in expired. Sign in again.';
  };
  const signIn = (opener: HTMLElement) =>
    run(opener, async () => {
      if (!(await account.signInAndLoad())) return 'Sign-in did not finish. Try again.';
      if (account.state.kind === 'signed-out') return expired(); // The first account check refused it (#631).
    });
  const signOut = (opener: HTMLElement) => run(opener, async () => account.signOut());

  const setUp = (opener: HTMLElement) =>
    run(opener, async () => {
      // Look again first: a new recovery code saved over the real one would lock the person out (#628).
      await account.refresh();
      if (account.state.kind === 'unlocked') return SET_UP_TEXT;
      if (account.state.kind === 'locked') return ALREADY_SET_UP_TEXT;
      if (account.state.kind === 'signed-out') return expired();
      if (account.state.kind !== 'needs-setup') return;
      const pending = await account.startSetUp();
      if (!(await showRecoveryCode(pending.recoveryCode, 'Set up encryption', opener))) return 'Encryption was not set up. Nothing was stored.';
      try {
        await account.finishSetUp(pending);
      } catch (error) {
        if (error instanceof AlreadySetUpError) {
          // The person must learn that the saved code is useless even if the account cannot be read now.
          await account.refresh().catch(() => {});
          return 'Another device set this account up meanwhile. The code you just saved does not open it; use the one saved there.';
        }
        throw error;
      }
      return SET_UP_TEXT;
    });

  const unlockWith = (opener: HTMLElement, method: 'recovery-code' | 'passphrase') =>
    run(opener, async () => {
      let problem = '';
      for (;;) {
        const { input, nodes } =
          method === 'recovery-code'
            ? field('account-code-field', 'Recovery code', 'text', 'Letters and digits; dashes and spaces are ignored.')
            : field('account-passphrase-field', 'Passphrase', 'password');
        const content = el('div', { className: 'account-dialog' }, ...nodes, errorLine(problem));
        setTimeout(() => input.focus(), 0); // After the dialog opens; it first focuses Cancel.
        if (!(await askConfirmChoice({ title: `Unlock with ${METHOD_LABELS[method].toLowerCase()}`, message: content, confirmLabel: 'Unlock', cancelLabel: 'Cancel', returnFocus: opener }))) return;
        // Every stored passphrase is at least this long, so a shorter one cannot match.
        if (method === 'passphrase' && input.value.normalize('NFC').length < PASSPHRASE_MIN) {
          problem = 'That passphrase does not unlock this account.';
          continue;
        }
        try {
          await account.unlock(method, input.value);
          return UNLOCKED_TEXT;
        } catch (error) {
          if (!(error instanceof WrongKeyError)) throw error;
          problem = method === 'recovery-code' ? 'That recovery code does not unlock this account.' : 'That passphrase does not unlock this account.';
        }
      }
    });

  const passkeyProblem = (error: unknown): string | undefined => {
    if (error instanceof PasskeyCancelledError) return 'The passkey request was cancelled or timed out.';
    if (error instanceof PasskeyUnsupportedError) return 'This passkey or browser cannot unlock encryption. Use the recovery code instead.';
    if (error instanceof WrongKeyError) return 'That passkey does not unlock this account.';
    return undefined;
  };

  const unlockPasskey = (opener: HTMLElement) =>
    run(opener, async () => {
      try {
        await account.unlockWithPasskey();
      } catch (error) {
        const problem = passkeyProblem(error);
        if (problem) return problem;
        throw error;
      }
      return UNLOCKED_TEXT;
    });

  /**
   * Asks for the recovery code, or (when replacing) the current passkey, to set up a passkey: the
   * page's key cannot be exported (#448). A wrong code keeps the dialog open; nothing is stored.
   */
  const setPasskey = (opener: HTMLElement, replacing: boolean) =>
    run(opener, async () => {
      if (
        replacing &&
        !(await askConfirmChoice({ title: 'Replace passkey?', message: `The new passkey replaces the old one for unlocking through this server. ${NOT_REVOKED_TEXT}`, confirmLabel: 'Replace passkey', cancelLabel: 'Keep', returnFocus: opener }))
      )
        return;
      const unchanged = `No passkey was ${replacing ? 'changed' : 'added'}.`;
      const title = replacing ? 'Replace passkey' : 'Add a passkey';
      let problem = '';
      for (;;) {
        const { input, nodes } = field('account-proof-code-field', 'Recovery code', 'text', 'Letters and digits; dashes and spaces are ignored.');
        const chosen = new AbortController();
        let proof: UnlockProof | null = null;
        const content = el('div', { className: 'account-dialog' }, el('p', { textContent: replacing ? PROOF_WITH_PASSKEY_TEXT : PROOF_TEXT }), ...nodes, errorLine(problem));
        if (replacing && account.passkeys.supported())
          content.append(
            button('account-proof-passkey', 'Use current passkey instead', () => {
              proof = { method: 'passkey-prf' };
              chosen.abort();
            }),
          );
        setTimeout(() => input.focus(), 0); // After the dialog opens; it first focuses Cancel.
        if (await askConfirmChoice({ title, message: content, confirmLabel: 'Continue', cancelLabel: 'Cancel', returnFocus: opener, signal: chosen.signal })) proof = { method: 'recovery-code', secret: input.value };
        input.value = '';
        if (!proof) return unchanged;
        try {
          await account.setPasskey(proof);
        } catch (error) {
          if (error instanceof WrongKeyError && (proof as UnlockProof).method === 'recovery-code') {
            problem = 'That recovery code does not unlock this account.';
            continue;
          }
          const passkey = passkeyProblem(error);
          if (passkey) return `${passkey} ${unchanged}`;
          throw error;
        }
        return replacing ? 'Passkey replaced.' : 'Passkey added. It can unlock this account wherever the passkey is available.';
      }
    });

  const newRecoveryCode = (opener: HTMLElement) =>
    run(opener, async () => {
      // After a failed attempt this is the same code for an hour: that attempt may have stored it.
      const replacement = await account.startRecoveryReplacement();
      if (!(await showRecoveryCode(replacement.recoveryCode, 'New recovery code', opener, RECOVERY_REPLACEMENT_TEXT))) return 'The recovery code was not changed.';
      try {
        await account.finishRecoveryReplacement(replacement);
      } catch (error) {
        if (error instanceof LiveSharePresentError) return 'The recovery code was not changed: this account has Live Share copies, which its current key opens.';
        if (error instanceof UnreadableDocumentError)
          return `The recovery code was not changed: the document saved to your account on ${new Date(error.savedAt).toLocaleString()} could not be decrypted, so its title is not known. Your old code still works.`;
        throw error;
      }
      return 'New recovery code saved. The old code, passkey and passphrase no longer unlock this account.';
    });

  const remove = (opener: HTMLElement, method: UnlockMethod) =>
    run(opener, async () => {
      const label = METHOD_LABELS[method];
      const final = method === 'passphrase' ? ' You cannot add a passphrase again. Before you remove it, make sure you have your recovery code; if not, choose New recovery code… first.' : '';
      if (!(await askConfirmChoice({ title: `Remove ${label.toLowerCase()}?`, message: `${label} will no longer unlock this account through this server. ${NOT_REVOKED_TEXT}${final}`, confirmLabel: 'Remove', cancelLabel: 'Keep', returnFocus: opener }))) return;
      await account.removeMethod(method);
      return `${label} removed.`;
    });

  const render = (state: AccountState): void => {
    const buttons: HTMLButtonElement[] = [];
    const add = (id: string, label: string, onClick: (opener: HTMLElement) => void) => {
      const control = button(id, label, () => onClick(control));
      control.disabled = busy;
      buttons.push(control);
    };
    switch (state.kind) {
      case 'signed-out':
        summary.textContent = 'Not signed in.';
        add('account-sign-in', 'Sign in', signIn);
        break;
      case 'not-invited':
        summary.textContent = 'Signed in, but this account is not invited yet.';
        add('account-sign-out', 'Sign out', signOut);
        break;
      case 'needs-setup':
        summary.textContent = 'Signed in. Set up encryption before saving documents to your account.';
        add('account-set-up', 'Set up encryption…', setUp);
        add('account-sign-out', 'Sign out', signOut);
        break;
      case 'locked':
        summary.textContent = 'Signed in. Encryption is locked on this page.';
        add('account-unlock-recovery', 'Unlock with recovery code…', (opener) => unlockWith(opener, 'recovery-code'));
        if (state.methods.includes('passphrase')) add('account-unlock-passphrase', 'Unlock with passphrase…', (opener) => unlockWith(opener, 'passphrase'));
        if (state.methods.includes('passkey-prf') && account.passkeys.supported()) add('account-unlock-passkey', 'Unlock with passkey', unlockPasskey);
        add('account-sign-out', 'Sign out', signOut);
        break;
      case 'unlocked': {
        summary.textContent = `Unlocked on this page. Unlock methods: ${state.methods.map((method) => METHOD_LABELS[method]).join(', ')}.`;
        add('account-lock', 'Lock', (opener) => run(opener, async () => account.lock()));
        // One set earlier still unlocks, but a passphrase is no longer offered: it can be guessed offline (#448).
        if (state.methods.includes('passphrase')) add('account-remove-passphrase', 'Remove passphrase…', (opener) => remove(opener, 'passphrase'));
        if (account.passkeys.supported()) {
          const hasPasskey = state.methods.includes('passkey-prf');
          add('account-passkey', hasPasskey ? 'Replace passkey…' : 'Add a passkey', (opener) => setPasskey(opener, hasPasskey));
          if (hasPasskey) add('account-remove-passkey', 'Remove passkey…', (opener) => remove(opener, 'passkey-prf'));
        }
        add('account-new-recovery', 'New recovery code…', newRecoveryCode);
        add('account-sign-out', 'Sign out', signOut);
        break;
      }
    }
    actions.replaceChildren(...buttons);
  };

  account.onChange((state) => {
    // Any other change comes from an action here, and `run` reports it and restores focus.
    const lockedItself = state.kind === 'locked' && state.idle === true;
    const focused = !busy && actions.contains(document.activeElement);
    render(state);
    if (!lockedItself) return;
    status.textContent = 'Locked after an hour without account use.';
    if (focused) actions.querySelector('button')?.focus({ preventScroll: true });
  });
  render(account.state);
}

function describeError(error: unknown): string {
  if (error instanceof AccountLockedError) return 'Nothing was changed: encryption is locked on this page. Unlock it and try again.';
  const status = (error as { status?: unknown }).status;
  if (typeof status === 'number') {
    if (status === 401) return 'Your sign-in expired. Sign in again.';
    if (status === 409) return 'The account changed on another device. Try again.';
    if (status === 429) return 'Too many requests. Wait a minute and try again.';
    return 'The account service could not complete this. Try again later.';
  }
  return 'The account service could not be reached. Check your connection and try again.';
}
