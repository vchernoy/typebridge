/**
 * Clerk sign-in for the optional account (#435): `VITE_ACCOUNT_SIGN_IN=clerk:<publishable key>`.
 *
 * Nothing about Clerk loads with the page. The Clerk library (pinned, with no code fetched from
 * Clerk's servers) is imported only when the person chooses Sign in, and Clerk's telemetry is off.
 * Signing in asks for an email address and then the code Clerk emails to it, in TypeBridge's own
 * dialogs. Accounts are invite-only: Clerk's sign-up is restricted, and the API also checks the
 * user id. An existing Clerk session (from an earlier visit) is used without asking again.
 */
import type { SignInProvider } from './sign-in';

/** The part of a Clerk sign-in attempt this module uses. */
export interface ClerkSignInAttempt {
  status: string | null;
  supportedFirstFactors: { strategy: string; emailAddressId?: string }[] | null;
  createdSessionId: string | null;
  prepareFirstFactor(params: { strategy: 'email_code'; emailAddressId: string }): Promise<ClerkSignInAttempt>;
  attemptFirstFactor(params: { strategy: 'email_code'; code: string }): Promise<ClerkSignInAttempt>;
}

/** The part of a loaded Clerk instance this module uses. */
export interface ClerkLike {
  session: { getToken(): Promise<string | null> } | null | undefined;
  client: { signIn: { create(params: { identifier: string }): Promise<ClerkSignInAttempt> } } | undefined;
  setActive(params: { session: string }): Promise<void>;
  signOut(): Promise<void>;
}

/** Asks the person for their email and code; null when they cancel. `problem` explains a retry. */
export interface ClerkSignInPrompts {
  email(problem: string): Promise<string | null>;
  code(email: string, problem: string): Promise<string | null>;
}

export interface ClerkSignInDeps {
  loadClerk: (publishableKey: string) => Promise<ClerkLike>;
  loadPrompts: () => Promise<ClerkSignInPrompts>;
}

async function loadBrowserClerk(publishableKey: string): Promise<ClerkLike> {
  // The variant without remotely hosted code: everything runs from this site's own bundle.
  const { Clerk } = await import('@clerk/clerk-js/no-rhc');
  const clerk = new Clerk(publishableKey);
  await clerk.load({ telemetry: false });
  return clerk as unknown as ClerkLike;
}

/** TypeBridge's own Sign in dialogs. */
export const loadBrowserPrompts = async (): Promise<ClerkSignInPrompts> => (await import('../ui/clerk-sign-in-prompts')).clerkSignInPrompts;

const browserDeps: ClerkSignInDeps = { loadClerk: loadBrowserClerk, loadPrompts: loadBrowserPrompts };

/** The first Clerk error code in a failed request, e.g. `form_identifier_not_found`. */
function clerkErrorCode(error: unknown): string {
  const errors = (error as { errors?: { code?: unknown }[] } | null)?.errors;
  return Array.isArray(errors) && typeof errors[0]?.code === 'string' ? errors[0].code : '';
}

export function emailProblem(error: unknown): string {
  switch (clerkErrorCode(error)) {
    case 'form_identifier_not_found':
      return 'That email address is not invited yet.';
    case 'form_param_format_invalid':
      return 'Enter an email address.';
    case 'too_many_requests':
      return 'Too many attempts. Wait a minute and try again.';
    default:
      return 'Could not sign in. Check your connection and try again.';
  }
}

export function codeProblem(error: unknown): string {
  switch (clerkErrorCode(error)) {
    case 'form_code_incorrect':
      return 'That code is not right. Use the code from the latest email.';
    case 'verification_expired':
    case 'verification_failed':
      return 'That code expired. Cancel and sign in again for a new one.';
    case 'too_many_requests':
      return 'Too many attempts. Wait a minute and try again.';
    default:
      return 'Could not check the code. Check your connection and try again.';
  }
}

export function clerkSignIn(publishableKey: string, deps: ClerkSignInDeps = browserDeps): SignInProvider {
  let clerk: ClerkLike | null = null;
  let loading: Promise<ClerkLike> | null = null;
  const load = () => {
    loading ??= deps.loadClerk(publishableKey).then(
      (loaded) => (clerk = loaded),
      (error: unknown) => {
        loading = null; // Let a later Sign in try again.
        throw error;
      },
    );
    return loading;
  };

  return {
    token: async () => (clerk?.session ? await clerk.session.getToken() : null),
    signedIn: () => !!clerk?.session,

    async signIn() {
      let loaded: ClerkLike;
      let prompts: ClerkSignInPrompts;
      try {
        [loaded, prompts] = await Promise.all([load(), deps.loadPrompts()]);
      } catch {
        return false;
      }
      if (loaded.session) return true;
      if (!loaded.client) return false;

      let problem = '';
      for (;;) {
        const email = await prompts.email(problem);
        if (email === null) return false;
        let attempt: ClerkSignInAttempt;
        try {
          attempt = await loaded.client.signIn.create({ identifier: email.trim() });
          const factor = attempt.supportedFirstFactors?.find((entry) => entry.strategy === 'email_code' && entry.emailAddressId);
          if (!factor?.emailAddressId) {
            problem = 'This account cannot sign in with an email code.';
            continue;
          }
          attempt = await attempt.prepareFirstFactor({ strategy: 'email_code', emailAddressId: factor.emailAddressId });
        } catch (error) {
          problem = emailProblem(error);
          continue;
        }

        let codeIssue = '';
        for (;;) {
          const code = await prompts.code(email.trim(), codeIssue);
          if (code === null) return false;
          try {
            attempt = await attempt.attemptFirstFactor({ strategy: 'email_code', code: code.replace(/\s+/g, '') });
          } catch (error) {
            codeIssue = codeProblem(error);
            continue;
          }
          if (attempt.status === 'complete' && attempt.createdSessionId) {
            await loaded.setActive({ session: attempt.createdSessionId });
            return !!loaded.session;
          }
          // A second factor or another step this app does not offer.
          problem = 'This account needs a sign-in step TypeBridge does not support yet.';
          break;
        }
      }
    },

    async signOut() {
      if (clerk?.session) await clerk.signOut();
    },
  };
}
