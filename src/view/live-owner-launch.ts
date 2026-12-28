/** Disabled owner child window UI. The descriptor only names a selection.
 * Fresh page account sign-in/unlock is explicit, and View/Edit mounting uses
 * the same one-shot ordinary editor host as a recipient. */
import { pageAccountOrNull, type Account } from '../account/account';
import { unlockStamp } from '../account/unlock-identity';
import { ACCOUNT_API } from '../account/client';
import { parseOwnerLaunchDescriptor, type OwnerLaunchDescriptor } from './live-owner-descriptor';
import { openSelectedOwnerLiveHost, type LiveHostResult, type LiveHostSeed, type OrdinaryLiveHost } from './live-document-host';
import { receiveOwnerWindow } from './live-owner-window';
import { isScrubbedLive } from '../live-route-scrub';

interface Dependencies {
  document: Document;
  enabled: () => boolean;
  isolated: () => boolean;
  signal: AbortSignal;
  /** Must instantiate/return this child page's account, not the opener's. */
  account: () => Account | null;
  mountOrdinary: (seed: LiveHostSeed, signal: AbortSignal, consent: boolean, active: () => boolean) => Promise<OrdinaryLiveHost>;
}

/** One descriptor, one fresh independent owner window. No account setup,
 * key changes, guest link, private document picker or persistence of secrets. */
export function createOwnerWindowLauncher(deps: Dependencies) {
  let used = false;
  return (value: OwnerLaunchDescriptor): Promise<LiveHostResult> => {
    if (used) return Promise.resolve({ kind: 'disabled' });
    used = true;
    const parsed = parseOwnerLaunchDescriptor(value);
    const life = new AbortController();
    const active = () => deps.enabled() && deps.isolated() && !life.signal.aborted && !deps.signal.aborted;
    const anchor = deps.document.getElementById('live-boot-status'), status = deps.document.getElementById('live-boot-message');
    const fallback = deps.document.getElementById('live-boot-close');
    if (!parsed || !active() || !anchor || !status) return Promise.resolve({ kind: 'disabled' });
    const descriptor: OwnerLaunchDescriptor = parsed;
    const candidate = deps.account();
    // Even a matching account must be independently unlocked on this page.
    if (!candidate || candidate.unlocked || candidate.state.kind === 'unlocked') {
      status.textContent = 'A fresh account session is required in this owner window.'; return Promise.resolve({ kind: 'denied' });
    }
    const account: Account = candidate;
    // The existing account prompts append a confirmation backdrop directly
    // to body. The disabled-live boot veil must keep hiding every unrelated
    // child until ordinary mount, including during owner authentication.
    const root = deps.document.documentElement;
    const clearSignInPresentation = () => { delete root.dataset.liveOwnerSignIn; };
    const controls = deps.document.createElement('div');
    anchor.append(controls); if (fallback) fallback.hidden = true;
    let busy = false, mounted = false;
    let cancelControl: HTMLButtonElement | undefined;
    const say = (message: string) => { status.textContent = message; };
    const clearInputs = () => { for (const input of Array.from(controls.querySelectorAll('input'))) input.value = ''; };
    return new Promise(resolve => {
      let settled = false;
      function finish(result: LiveHostResult) {
        if (settled) return;
        settled = true; clearSignInPresentation(); clearInputs(); controls.replaceChildren(); controls.remove();
        if (fallback) fallback.hidden = false;
        if (result.kind !== 'mounted') {
          deps.signal.removeEventListener('abort', close);
          account.lock();
        }
        resolve(result);
      }
      const close = () => {
        deps.signal.removeEventListener('abort', close);
        life.abort(); account.lock(); say('Owner window closed. Reopen the working copy from your account.');
        finish({ kind: 'disabled' });
      };
      deps.signal.addEventListener('abort', close, { once: true });
      const button = (text: string, action: () => Promise<void> | void) => {
        const b = deps.document.createElement('button'); b.type = 'button'; b.textContent = text; b.disabled = busy;
        b.addEventListener('click', () => {
          if (busy || b.disabled || !active() || settled) return;
          busy = true;
          for (const control of Array.from(controls.querySelectorAll('button'))) if (control !== cancelControl) control.disabled = true;
          void Promise.resolve().then(action).catch(() => { if (active() && !settled) say('Account action not confirmed. Try again or close this window.'); })
            .finally(() => {
              busy = false;
              if (!active()) { account.lock(); finish({ kind: 'disabled' }); }
              else if (!settled) render(false);
            });
        });
        controls.append(b); return b;
      };
      function render(updateStatus = true) {
        clearInputs(); controls.replaceChildren();
        const state = account.state;
        if (state.kind === 'signed-out') {
          if (updateStatus) say('Sign in to your owner account in this window.');
          button('Sign in', async () => {
            if (!active()) return;
            root.dataset.liveOwnerSignIn = '1';
            life.signal.addEventListener('abort', clearSignInPresentation, { once: true });
            try {
              if (!await account.signInAndLoad()) say('Sign-in not completed. Try again.');
              else if (active()) say('Signed in. Unlock the selected owner account here.');
            } finally {
              life.signal.removeEventListener('abort', clearSignInPresentation);
              clearSignInPresentation();
            }
          });
        } else if (state.kind === 'locked') {
          if (updateStatus) say('Unlock your owner account in this window. The original remains in the other window.');
          const addUnlock = (method: 'recovery-code' | 'passphrase', label: string) => {
            const field = deps.document.createElement('input'); field.type = 'password'; field.autocomplete = 'off';
            field.setAttribute('aria-label', label); const row = deps.document.createElement('label'); row.textContent = label + ' '; row.append(field); controls.append(row);
            button('Unlock with ' + label.toLowerCase(), async () => {
              const secret = field.value; field.value = '';
              if (!active()) return;
              await account.unlock(method, secret, { signal: life.signal, allowed: active });
              if (active()) say(account.unlocked?.keyId === descriptor.keyId ? 'Account unlocked. Confirm how to open the working copy.' : 'The selected owner account is not unlocked. Check sign-in or close this window.');
            });
          };
          if (state.methods.includes('recovery-code')) addUnlock('recovery-code', 'Recovery code');
          if (state.methods.includes('passphrase')) addUnlock('passphrase', 'Passphrase');
          if (state.methods.includes('passkey-prf') && account.passkeys.supported()) button('Unlock with passkey', async () => {
            if (!active()) return;
            await account.unlockWithPasskey({ signal: life.signal, allowed: active });
            if (active()) say(account.unlocked?.keyId === descriptor.keyId ? 'Account unlocked. Confirm how to open the working copy.' : 'The selected owner account is not unlocked. Check sign-in or close this window.');
          });
        } else if (state.kind === 'unlocked' && account.unlocked?.keyId === descriptor.keyId) {
          if (updateStatus) say('Account unlocked. Confirm how to open the working copy.');
          button(descriptor.mode === 'edit' ? 'Open owner Edit — allow plaintext local recovery and automatic publishing' : 'Open owner View (memory only)', async () => {
            const unlock = unlockStamp(account.unlocked);
            if (!active() || !unlock || unlock.keyId !== descriptor.keyId) return;
            const consent = descriptor.mode === 'edit';
            say('Verifying the selected working copy…');
            const result = await openSelectedOwnerLiveHost(account, descriptor, {
              enabled: active, signal: life.signal, allowLocalMirror: consent,
              mountOrdinary: seed => deps.mountOrdinary(seed, life.signal, consent && seed.mode === 'edit', () => active() && (mounted || unlockStamp(account.unlocked) === unlock)),
            });
            if (!active()) { if (result.kind === 'mounted') result.detach(); finish({ kind: 'disabled' }); return; }
            if (result.kind === 'mounted') { mounted = true; finish(result); }
            else { say(result.kind === 'denied' ? 'This owner selection is no longer authorized or has changed. Reopen it from your account.' : 'Could not safely open this owner working copy. Reopen it to retry.'); finish(result); }
          });
        } else {
          say('This is not the selected unlocked owner account. Close this window and reopen from the correct account.');
        }
        const cancel = deps.document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Close Live Share'; cancelControl = cancel;
        cancel.addEventListener('click', close); controls.append(cancel);
      }
      render();
    });
  };
}

/** Actual local-only child entry. An isolated fixture must call this AFTER
 * editor-entry has finished disabled boot. No shipped module invokes it. */
export async function receiveAndLaunchExistingOwnerWindow(options: { enabled: () => boolean; signal: AbortSignal }): Promise<LiveHostResult> {
  const isolated = () => window.top === window && window.location.pathname === '/editor.html' && isScrubbedLive(window.location) &&
    document.documentElement.dataset.liveBoot === 'missing';
  const descriptor = await receiveOwnerWindow(window, { ...options, isolated });
  if (!descriptor || !isolated() || !options.enabled() || options.signal.aborted) return { kind: 'disabled' };
  // Only a trusted same-origin account API can serve this disabled local route.
  const account = () => {
    try {
      const api = new URL(ACCOUNT_API);
      if (api.origin !== window.location.origin || api.pathname.replace(/\/$/, '') !== '/api/v1' || api.search || api.hash || api.username || api.password) return null;
      return pageAccountOrNull();
    } catch { return null; }
  };
  return createOwnerWindowLauncher({ ...options, document, isolated, account,
    mountOrdinary: async (seed, signal, consent, active) => {
      const { mountExistingMainLiveHost } = await import('./live-main-mount');
      return mountExistingMainLiveHost(seed, { enabled: active, signal, allowLocalMirror: consent });
    },
  })(descriptor);
}
