import { describe, expect, it } from 'vitest';
import { clerkSignIn, type ClerkLike, type ClerkSignInAttempt, type ClerkSignInPrompts } from './clerk-sign-in';
import { createSignIn } from './sign-in';

const apiError = (code: string) => Object.assign(new Error(code), { errors: [{ code }] });

/** A Clerk stand-in: `invited` may sign in, and `123456` is the emailed code. */
function fakeClerk(invited: string, options: { session?: boolean; factors?: ClerkSignInAttempt['supportedFirstFactors'] } = {}) {
  const calls: string[] = [];
  let session = options.session ? { getToken: async () => 'token-1' } : null;
  const attempt = (status: string | null, created: string | null = null): ClerkSignInAttempt => ({
    status,
    createdSessionId: created,
    supportedFirstFactors: options.factors ?? [{ strategy: 'email_code', emailAddressId: 'idn_1' }],
    async prepareFirstFactor(params) {
      calls.push(`prepare ${params.emailAddressId}`);
      return attempt('needs_first_factor');
    },
    async attemptFirstFactor(params) {
      calls.push(`code ${params.code}`);
      if (params.code !== '123456') throw apiError('form_code_incorrect');
      return attempt('complete', 'sess_1');
    },
  });
  const clerk: ClerkLike = {
    get session() {
      return session;
    },
    client: {
      signIn: {
        async create({ identifier }) {
          calls.push(`email ${identifier}`);
          if (identifier !== invited) throw apiError('form_identifier_not_found');
          return attempt('needs_first_factor');
        },
      },
    },
    async setActive({ session: id }) {
      calls.push(`active ${id}`);
      session = { getToken: async () => 'token-1' };
    },
    async signOut() {
      calls.push('sign out');
      session = null;
    },
  };
  return { clerk, calls };
}

/** Answers the dialogs from a script and records the problems they were shown. */
function scripted(answers: (string | null)[]) {
  const shown: string[] = [];
  const prompts: ClerkSignInPrompts = {
    email: async (problem) => (shown.push(`email:${problem}`), answers.shift() ?? null),
    code: async (email, problem) => (shown.push(`code:${email}:${problem}`), answers.shift() ?? null),
  };
  return { prompts, shown };
}

describe('Clerk sign-in (#435)', () => {
  it('loads nothing until Sign in, then signs in with an emailed code', async () => {
    const { clerk, calls } = fakeClerk('me@example.com');
    let loads = 0;
    const { prompts, shown } = scripted(['nobody@example.com', ' me@example.com ', '000000', '123 456']);
    const provider = clerkSignIn('pk_test_x', { loadClerk: async () => (loads++, clerk), loadPrompts: async () => prompts });

    expect(provider.signedIn()).toBe(false);
    expect(await provider.token()).toBeNull();
    expect(loads).toBe(0);

    expect(await provider.signIn()).toBe(true);
    expect(loads).toBe(1);
    expect(shown).toEqual([
      'email:',
      'email:That email address is not invited yet.',
      'code:me@example.com:',
      'code:me@example.com:That code is not right. Use the code from the latest email.',
    ]);
    expect(calls).toEqual(['email nobody@example.com', 'email me@example.com', 'prepare idn_1', 'code 000000', 'code 123456', 'active sess_1']);
    expect(provider.signedIn()).toBe(true);
    expect(await provider.token()).toBe('token-1');

    await provider.signOut();
    expect(provider.signedIn()).toBe(false);
    expect(await provider.token()).toBeNull();
  });

  it('uses an existing session without asking, and reports a cancel or a failed load as not signed in', async () => {
    const signedIn = fakeClerk('me@example.com', { session: true });
    const asked = scripted([]);
    const existing = clerkSignIn('pk_test_x', { loadClerk: async () => signedIn.clerk, loadPrompts: async () => asked.prompts });
    expect(await existing.signIn()).toBe(true);
    expect(asked.shown).toEqual([]);

    const cancelled = scripted([null]);
    const fresh = fakeClerk('me@example.com');
    expect(await clerkSignIn('pk_test_x', { loadClerk: async () => fresh.clerk, loadPrompts: async () => cancelled.prompts }).signIn()).toBe(false);
    expect(fresh.calls).toEqual([]);

    let tries = 0;
    const offline = clerkSignIn('pk_test_x', {
      loadClerk: async () => {
        if (tries++ === 0) throw new Error('offline');
        return fresh.clerk;
      },
      loadPrompts: async () => scripted([null]).prompts,
    });
    expect(await offline.signIn()).toBe(false);
    // A later Sign in loads again instead of keeping the failure.
    expect(await offline.signIn()).toBe(false);
    expect(tries).toBe(2);
  });

  it('explains an account without email codes', async () => {
    const { clerk } = fakeClerk('me@example.com', { factors: [{ strategy: 'oauth_google' }] });
    const { prompts, shown } = scripted(['me@example.com', null]);
    expect(await clerkSignIn('pk_test_x', { loadClerk: async () => clerk, loadPrompts: async () => prompts }).signIn()).toBe(false);
    expect(shown).toEqual(['email:', 'email:This account cannot sign in with an email code.']);
  });

  it('is chosen by a clerk: setting with a publishable key', () => {
    expect(createSignIn('clerk:pk_test_b3Blbi1zcXVpcnJlbC03Mzc1LmNsZXJrLmFjY291bnRzLmRldiQ')).not.toBeNull();
    expect(createSignIn('clerk:sk_test_secret')).toBeNull();
    expect(createSignIn('')).toBeNull();
  });
});
