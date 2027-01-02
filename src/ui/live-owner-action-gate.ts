/**
 * Live Share owner controls: runs one owner action at a time, and asks before those that change
 * who has access or what is saved. A failed action says only that it could not be confirmed: an
 * error's own text is never shown.
 */
import type { ConfirmChoiceOptions } from './confirm-dialog';
import type { LiveOwnerLifetime } from './live-owner-lifetime';

/** True when the person agreed and the controls are still usable. */
export type AskOwner = (opener: HTMLElement, title: string, message: string | Node, confirmLabel: string) => Promise<boolean>;
/** `opener` is the pressed button, which gets the focus back. */
export type LiveOwnerAction = (opener: HTMLButtonElement) => Promise<void>;

export type LiveOwnerActionGate = {
  busy: () => boolean;
  run: (opener: HTMLButtonElement, action: LiveOwnerAction) => void;
  ask: AskOwner;
};

export function createLiveOwnerActionGate(deps: {
  lifetime: Pick<LiveOwnerLifetime, 'active' | 'ensure' | 'use' | 'signal'>;
  confirm: (options: ConfirmChoiceOptions) => Promise<boolean>;
  tell: (text: string) => void;
  /** Shows the controls again: an action starts or has ended. */
  refresh: () => void;
  /** An action has ended; its button was disabled meanwhile and may have lost the focus. */
  restoreFocus: (pressed: HTMLButtonElement) => void;
}): LiveOwnerActionGate {
  const { lifetime } = deps;
  let busy = false;
  return {
    busy: () => busy,
    run: (opener, action) => {
      // Only a press that can act counts as use of the account.
      if (busy || opener.disabled || !lifetime.active() || !lifetime.use()) return;
      busy = true;
      deps.refresh();
      // Called within the press itself: an owner window can be opened only there.
      void action(opener)
        .catch(() => deps.tell('Could not confirm this owner action. Review the current saved state before trying again.'))
        .finally(() => {
          busy = false;
          deps.refresh();
          if (lifetime.active()) deps.restoreFocus(opener);
        });
    },
    ask: async (opener, title, message, confirmLabel) => {
      lifetime.ensure();
      const accepted = await deps.confirm({ title, message, confirmLabel, cancelLabel: 'Cancel', returnFocus: opener, signal: lifetime.signal });
      return accepted && lifetime.active();
    },
  };
}
