/**
 * The account for Share → Short link on the reading page (#435). The reading page has no
 * Settings, so the dialog signs in itself. Nothing is loaded or sent until Sign in is pressed:
 * readers who only read never contact the sign-in service or the account API.
 */
import type { ShortLinkAccountApi } from '../view/embed-api';

type AccountModule = typeof import('../account/account');

export function readerShortLinkAccount(
  configured = Boolean(import.meta.env.VITE_ACCOUNT_API && import.meta.env.VITE_ACCOUNT_SIGN_IN),
  load: () => Promise<AccountModule> = () => import('../account/account'),
): ShortLinkAccountApi | null {
  if (!configured) return null;
  let loaded: AccountModule | undefined;
  const account = () => loaded?.pageAccountOrNull() ?? null;
  return {
    // Before sign-in the account code is not even loaded: not signed in, free expiries only.
    expiries: async () => (await account()?.shortLinkExpiries()) ?? null,
    token: async () => (await account()?.sessionToken()) ?? null,
    async signIn() {
      loaded ??= await load();
      const current = account();
      if (!(await current?.signInAndLoad())) return false;
      if (current!.state.kind !== 'signed-out') return true;
      // The first account check refused it (#642). End the sign-in service's session too, as
      // Settings does (#640), or the next sign-in would reuse it. The page is signed out even
      // if the service cannot be reached.
      await current!.signOut().catch(() => {});
      return 'expired';
    },
  };
}
