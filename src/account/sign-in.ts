/**
 * Who is signed in to the optional account (#435). The account API needs a session token from
 * the sign-in service; this module hides which service that is. Until one is configured
 * (`VITE_ACCOUNT_SIGN_IN`), there is no provider and no account UI.
 *
 * `clerk:<publishable key>` signs in with Clerk (see clerk-sign-in.ts).
 *
 * `test:<url>` is for end-to-end tests only: signing in asks `<url>` for a token, which the
 * tests answer with tokens the test account server accepts. Production builds never set it.
 */
import type { TokenSource } from './client';
import { clerkSignIn } from './clerk-sign-in';

export const ACCOUNT_SIGN_IN: string = (import.meta.env.VITE_ACCOUNT_SIGN_IN as string | undefined) ?? '';

export interface SignInProvider {
  /** The session token of whoever is signed in, or null when nobody is. */
  token: TokenSource;
  signedIn(): boolean;
  /** Signs in; false when the person cancelled or it failed. */
  signIn(): Promise<boolean>;
  signOut(): Promise<void>;
}

export function createSignIn(spec = ACCOUNT_SIGN_IN, fetchImpl: typeof fetch = (input, init) => fetch(input, init)): SignInProvider | null {
  if (spec.startsWith('test:')) return testSignIn(spec.slice('test:'.length), fetchImpl);
  if (/^clerk:pk_(test|live)_[A-Za-z0-9+/=_-]+$/.test(spec)) return clerkSignIn(spec.slice('clerk:'.length));
  return null;
}

/** Holds a token from a test endpoint in memory only: reloading the page signs out. */
function testSignIn(url: string, fetchImpl: typeof fetch): SignInProvider {
  let current: string | null = null;
  return {
    token: async () => current,
    signedIn: () => current !== null,
    async signIn() {
      try {
        const response = await fetchImpl(url, { method: 'POST', credentials: 'omit', cache: 'no-store' });
        const body = response.ok ? ((await response.json()) as { token?: unknown }) : {};
        current = typeof body.token === 'string' ? body.token : null;
      } catch {
        current = null;
      }
      return current !== null;
    },
    async signOut() {
      current = null;
    },
  };
}
