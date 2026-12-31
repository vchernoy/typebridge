/**
 * Share → Short link → Sign in for longer links. Reading page: no Settings, so the dialog offers
 * sign-in itself for the plan's expiries. Nothing loads or is sent until it is pressed; with a
 * session already in this browser it asks nothing.
 */
import { readOwnerKey, type ShortExpiry } from '../editor/short-link';
import type { ShortLinkAccountApi } from '../view/embed-api';
import { isFree } from './short-link-expiry';

export type ShortLinkSignInDeps = {
  account?: () => ShortLinkAccountApi | null;
  /** Closes the dialog for the sign-in prompts; what `run` resolves to is called once it is back. */
  requestSignIn: (run: () => Promise<() => void>) => void;
  /** Offers what the account's plan allows. */
  applyAccountChoices: (choices: ShortExpiry[]) => void;
  announce: (text: string) => void;
  focusExpiry: () => void;
};

export type ShortLinkSignIn = {
  element: HTMLElement;
  /** Offers sign-in where this dialog can do it and it would add something. */
  offer: (account: ShortLinkAccountApi, signedIn: boolean) => void;
};

export function createShortLinkSignIn(deps: ShortLinkSignInDeps): ShortLinkSignIn {
  const signInRow = document.createElement('p');
  signInRow.className = 'share-short-sign-in';
  signInRow.hidden = true;
  const signInButton = document.createElement('button');
  signInButton.type = 'button';
  signInButton.id = 'share-short-sign-in';
  signInButton.className = 'text-button share-text-button';
  signInButton.textContent = 'Sign in for longer links';
  const signInStatus = document.createElement('span');
  signInStatus.className = 'share-short-sign-in-status';
  signInStatus.setAttribute('aria-live', 'polite');
  signInRow.append(signInButton, signInStatus);

  /** The dialog is back after signing in. */
  const report = (authenticated: boolean | 'expired', choices: ShortExpiry[] | null): void => {
    if (choices === null) {
      signInStatus.textContent =
        authenticated === 'expired'
          ? 'Your sign-in expired. Sign in again.'
          : authenticated
            ? 'Signed in, but your plan could not be read. Try again.'
            : 'Sign-in did not finish.';
      signInButton.focus();
      return;
    }
    deps.applyAccountChoices(choices);
    signInRow.hidden = true;
    deps.announce(choices.some((choice) => !isFree(choice))
      ? 'Signed in. Your plan’s expiries are now in the list.'
      : 'Signed in. Your plan allows these expiries.');
    deps.focusExpiry();
  };

  signInButton.addEventListener('click', () => {
    const account = deps.account?.();
    if (!account?.signIn) return;
    const signIn = account.signIn.bind(account);
    deps.requestSignIn(async () => {
      let authenticated: boolean | 'expired' = false;
      let choices: ShortExpiry[] | null = null;
      try {
        authenticated = await signIn();
        if (authenticated === true) choices = await account.expiries();
      } catch {
        // The restored dialog reports the outcome and lets the reader try again.
      }
      return () => report(authenticated, choices);
    });
  });

  return {
    element: signInRow,
    offer: (account, signedIn) => {
      signInRow.hidden = signedIn || !account.signIn || readOwnerKey() !== '';
    },
  };
}
