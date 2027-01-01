/**
 * Share → the dialog on the page: opening, closing with the focus returned, and making way for the
 * sign-in prompts, which use the same confirmation queue. What the dialog shows lives on meanwhile.
 */
import { askConfirmChoice } from './confirm-dialog';

export type ShareSheetDeps = {
  content: HTMLElement;
  returnFocus: () => HTMLElement;
  /** False once the page shows something else: the dialog does not come back after signing in. */
  current?: () => boolean;
};

export type ShareSheet = {
  /**
   * Resolves when the person closes the dialog, or when it does not come back after signing in.
   * `onClosed` runs first, at once, so that answers still on their way find nothing to change.
   */
  open: (onClosed?: () => void) => Promise<void>;
  /** Closes the dialog and calls `run`; what it resolves to is called once the dialog is back. */
  requestSignIn: (run: () => Promise<() => void>) => void;
};

export function createShareSheet({ content, returnFocus, current }: ShareSheetDeps): ShareSheet {
  let closeSheet = new AbortController();
  let signIn: (() => Promise<() => void>) | undefined;
  return {
    open: async (onClosed) => {
      try {
        let onOpen: (() => void) | undefined;
        do {
          await askConfirmChoice({
            title: 'Share link', message: content, cancelLabel: 'Close', closeInHeader: true,
            returnFocus: returnFocus(), signal: closeSheet.signal, onOpen,
          });
          if (!signIn) break;
          const run = signIn;
          signIn = undefined;
          onOpen = await run();
          closeSheet = new AbortController();
        } while (!current || current());
      } finally {
        onClosed?.();
      }
    },
    requestSignIn: (run) => {
      signIn = run;
      closeSheet.abort();
    },
  };
}
