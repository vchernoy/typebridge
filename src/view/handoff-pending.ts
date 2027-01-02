/**
 * The request for editing that this window has in flight (#175 step 4), at most one: its identity,
 * the input held until editing arrives here, and the wait for an answer. What to do with an answer
 * is decided in handoff-requester.ts.
 */
import { HANDOFF_YIELD_TIMEOUT_MS, type BufferedInsert } from './handoff';

export type HandoffTarget = { requestId: string; documentId: string };

export type PendingHandoff = {
  active: () => boolean;
  /** Whether `requestId` is still in flight. It may have ended during any await. */
  isCurrent: (requestId: string) => boolean;
  /** The request in flight; empty strings when there is none. */
  target: () => HandoffTarget;
  /** Starts a request for `documentId` and returns its id. `held` is the input that caused it. */
  begin: (documentId: string, held?: BufferedInsert[]) => string;
  /** Keeps input to replay once editing arrives here. */
  hold: (insert: BufferedInsert) => void;
  /** Runs `onTimeout` when the request is still in flight after the wait for a cooperative yield. */
  waitForAnswer: (onTimeout: () => void) => void;
  /** The takeover begins: an answer doesn't count any more, so one request never takes over twice at a time (#812). */
  beginTakeover: () => void;
  takingOver: () => boolean;
  /** Edit here was chosen during a takeover: if that one fails, the same request goes on and steals. */
  stealIfItFails: () => void;
  stealChosen: () => boolean;
  /** Waits for Edit here instead of an answer. The request stays in flight and input is still held. */
  pause: () => void;
  /** Edit here was chosen: goes on with the same request. False when none is paused for `documentId`. */
  resume: (documentId: string) => boolean;
  /** Ends the request and returns it as it was. */
  end: () => HandoffTarget & { held: BufferedInsert[]; paused: boolean };
};

export function createPendingHandoff(): PendingHandoff {
  let active = false;
  let requestId = '';
  let documentId = '';
  let held: BufferedInsert[] = [];
  let paused = false;
  let takingOver = false;
  let stealChosen = false;
  let yieldTimer: ReturnType<typeof setTimeout> | undefined;

  const isCurrent = (id: string): boolean => active && requestId === id;
  const stopWaiting = (): void => {
    clearTimeout(yieldTimer);
    yieldTimer = undefined;
  };

  return {
    active: () => active,
    isCurrent,
    target: () => ({ requestId, documentId }),
    begin: (forDocument, initial) => {
      active = true;
      paused = false;
      takingOver = false;
      stealChosen = false;
      documentId = forDocument;
      requestId = crypto.randomUUID();
      held = initial ? initial.slice() : [];
      return requestId;
    },
    hold: insert => { held.push(insert); },
    waitForAnswer: onTimeout => {
      const asked = requestId;
      yieldTimer = setTimeout(() => { if (isCurrent(asked)) onTimeout(); }, HANDOFF_YIELD_TIMEOUT_MS);
    },
    beginTakeover: () => {
      stopWaiting();
      paused = false;
      takingOver = true;
    },
    takingOver: () => takingOver,
    stealIfItFails: () => { stealChosen = true; },
    stealChosen: () => stealChosen,
    pause: () => {
      stopWaiting();
      paused = true;
    },
    resume: shownDocument => {
      if (!paused || documentId !== shownDocument) return false;
      paused = false;
      return true;
    },
    end: () => {
      const ended = { requestId, documentId, held, paused };
      active = false;
      requestId = '';
      documentId = '';
      held = [];
      paused = false;
      takingOver = false;
      stealChosen = false;
      stopWaiting();
      return ended;
    },
  };
}
