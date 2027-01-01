/**
 * The second phase of giving up editing (#175 step 4): the lock is released and the editor is
 * read-only, but the text stays here until the requester confirms that it took over. Only then is
 * it replaced. A failed takeover, or no confirmation in time, takes editing back.
 */
import { HANDOFF_CONFIRM_TIMEOUT_MS } from './handoff';

export type ParkedHandoffHooks = {
  /** After confirmed takeover: replace parked dirty text with last saved (only if still on `documentId`). */
  discardParkedText: (documentId: string) => Promise<void>;
  /** After failed/timed-out takeover: try to re-acquire for `documentId` while keeping parked text. */
  recoverParkedOwnership: (documentId: string) => Promise<void>;
};

export type ParkedHandoff = {
  /** The parked document, or '' while nothing is parked. */
  documentId: () => string;
  /** The lock is released for `requestId`: wait for its confirmation. */
  begin: (requestId: string, documentId: string) => void;
  /** The requester took over, or did not. Ignored when another request is parked, or none. */
  confirm: (requestId: string, ok: boolean) => void;
  /** Takes editing back now, if something is parked. */
  recover: () => void;
  /** Neither discards nor recovers: the caller decides what happens to the text. */
  forget: () => void;
};

export function createParkedHandoff(deps: ParkedHandoffHooks): ParkedHandoff {
  let parkedRequestId = '';
  let parkedDocumentId = '';
  let confirmTimer: ReturnType<typeof setTimeout> | undefined;

  const forget = (): void => {
    parkedRequestId = '';
    parkedDocumentId = '';
    clearTimeout(confirmTimer);
    confirmTimer = undefined;
  };
  const takeBack = (): void => {
    const documentId = parkedDocumentId;
    forget();
    void deps.recoverParkedOwnership(documentId);
  };

  return {
    documentId: () => parkedDocumentId,
    begin: (requestId, documentId) => {
      forget();
      parkedRequestId = requestId;
      parkedDocumentId = documentId;
      confirmTimer = setTimeout(() => {
        if (parkedRequestId === requestId) takeBack();
      }, HANDOFF_CONFIRM_TIMEOUT_MS);
    },
    confirm: (requestId, ok) => {
      if (!parkedRequestId || parkedRequestId !== requestId) return;
      const documentId = parkedDocumentId;
      forget();
      void (async () => {
        if (ok) await deps.discardParkedText(documentId);
        else await deps.recoverParkedOwnership(documentId);
      })();
    },
    recover: () => { if (parkedRequestId) takeBack(); },
    forget,
  };
}
