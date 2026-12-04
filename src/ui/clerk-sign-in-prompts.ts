/**
 * The Sign in dialogs for Clerk (#435): an email address, then the code Clerk emails to it.
 * Loaded only when the person chooses Sign in. The entered email and code go only to Clerk.
 */
import type { ClerkSignInPrompts } from '../account/clerk-sign-in';
import { el, errorLine, field } from './account-fields';
import { askConfirmChoice } from './confirm-dialog';

/** Where focus goes when a dialog closes: whatever opened Sign in. */
function opener(): HTMLElement | undefined {
  return document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined;
}

async function ask(title: string, intro: string, input: { input: HTMLInputElement; nodes: Node[] }, problem: string, confirmLabel: string, returnFocus: HTMLElement | undefined): Promise<string | null> {
  const content = el('div', { className: 'account-dialog' }, el('p', { textContent: intro }), ...input.nodes, errorLine(problem));
  setTimeout(() => input.input.focus(), 0); // After the dialog opens; it first focuses Cancel.
  const accepted = await askConfirmChoice({ title, message: content, confirmLabel, cancelLabel: 'Cancel', ...(returnFocus ? { returnFocus } : {}) });
  return accepted ? input.input.value : null;
}

let returnFocus: HTMLElement | undefined;

export const clerkSignInPrompts: ClerkSignInPrompts = {
  email(problem) {
    returnFocus = opener() ?? returnFocus;
    const email = field('account-sign-in-email', 'Email address', 'text');
    email.input.type = 'email';
    email.input.autocomplete = 'email';
    email.input.inputMode = 'email';
    return ask('Sign in', 'Accounts are invite-only for now. We’ll email you a sign-in code.', email, problem, 'Send code', returnFocus);
  },
  code(address, problem) {
    const code = field('account-sign-in-code', 'Code', 'text');
    code.input.autocomplete = 'one-time-code';
    code.input.inputMode = 'numeric';
    return ask('Enter the code', `Enter the code we sent to ${address}.`, code, problem, 'Sign in', returnFocus);
  },
};
