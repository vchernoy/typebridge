/**
 * A stand-in for Clerk in end-to-end tests (#435), used only with the `test:` sign-in provider
 * and the `__typebridgeTestClerk` test knob. It accepts one email and one code, and gets the
 * session token from the test token URL, so the real Sign in dialogs run against the test server.
 */
import type { ClerkLike, ClerkSignInAttempt } from './clerk-sign-in';

const apiError = (code: string) => Object.assign(new Error(code), { errors: [{ code }] });

export function testClerk(accept: { email: string; code: string }, tokenUrl: string, fetchImpl: typeof fetch): ClerkLike {
  let token: string | null = null;
  const attempt = (complete: boolean): ClerkSignInAttempt => ({
    status: complete ? 'complete' : 'needs_first_factor',
    createdSessionId: complete ? 'sess_test' : null,
    supportedFirstFactors: [{ strategy: 'email_code', emailAddressId: 'idn_test' }],
    prepareFirstFactor: async () => attempt(false),
    async attemptFirstFactor({ code }) {
      if (code !== accept.code) throw apiError('form_code_incorrect');
      return attempt(true);
    },
  });
  const clerk: ClerkLike = {
    get session() {
      return token === null ? null : { getToken: async () => token };
    },
    client: {
      signIn: {
        async create({ identifier }) {
          if (identifier !== accept.email) throw apiError('form_identifier_not_found');
          return attempt(false);
        },
      },
    },
    async setActive() {
      const response = await fetchImpl(tokenUrl, { method: 'POST', credentials: 'omit', cache: 'no-store' });
      const body = response.ok ? ((await response.json()) as { token?: unknown }) : {};
      token = typeof body.token === 'string' ? body.token : null;
    },
    async signOut() {
      token = null;
    },
  };
  return clerk;
}
