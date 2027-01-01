/**
 * One privacy change runs at a time (#257). This owns whether one is running, the gate that
 * document switches wait for, and the Private session value that arrived meanwhile. No DOM, no
 * storage.
 */
export type PrivacyTransition = {
  active: () => boolean;
  /** Resolves when the running change ends; undefined while none runs. */
  gate: () => Promise<void> | undefined;
  /** Starts a change; `sessionOn` is the Private session value it applies, when it applies one. */
  begin: (sessionOn?: boolean) => void;
  end: () => void;
  /** A Private session value that arrived while a change runs: applied after it, or ignored. */
  queueSession: (sessionOn: boolean) => void;
  /** The Private session value to apply once the change has ended, if any. */
  takeQueuedSession: () => boolean | undefined;
};

export function createPrivacyTransition(): PrivacyTransition {
  let active = false;
  let autosaveToggleGate: Promise<void> | undefined;
  let releaseAutosaveToggleGate: (() => void) | undefined;
  let pendingSession: boolean | undefined;
  /** Session value currently being applied (not document go-private). */
  let sessionApplyTarget: boolean | undefined;

  function beginGate(): void {
    if (autosaveToggleGate) return;
    autosaveToggleGate = new Promise(resolve => {
      releaseAutosaveToggleGate = () => {
        autosaveToggleGate = undefined;
        releaseAutosaveToggleGate = undefined;
        resolve();
      };
    });
  }

  return {
    active: () => active,
    gate: () => autosaveToggleGate,
    begin: sessionOn => {
      active = true;
      sessionApplyTarget = sessionOn;
      beginGate();
    },
    end: () => {
      releaseAutosaveToggleGate?.();
      active = false;
      sessionApplyTarget = undefined;
    },
    queueSession: sessionOn => {
      // Same-tab host fan-out + storage can both arrive while the first last-save awaits.
      // Do not queue a replay of the same target — that would re-snapshot post-session typing (#260 P1).
      // A same-target reassertion after an opposite queue must cancel that stale pending first
      // (on → off → on while in flight), or takeQueuedSession() would return the stale value (#260 P1).
      if (sessionApplyTarget === sessionOn) {
        if (pendingSession !== undefined && pendingSession !== sessionOn) {
          pendingSession = undefined;
        }
        return;
      }
      if (pendingSession === sessionOn) return;
      pendingSession = sessionOn;
    },
    takeQueuedSession: () => {
      const queued = pendingSession;
      pendingSession = undefined;
      return queued;
    },
  };
}
