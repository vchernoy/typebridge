/**
 * Share → what is shared: the title, text and current parameter values as they were when the dialog
 * opened, and the full link that carries them with the person's choices. No DOM, and nothing is sent.
 */
import { inspectInputSnapshot, type InputSnapshot } from '../editor/input-snapshot';
import { storedQuizState, type StoredQuizState } from '../editor/quiz-state';
import { encodeSharePayload, shareUrl, type ShareView } from '../editor/share-link';

export const TOO_LARGE_TEXT = 'This document is too large to share as a link. Export it as a file instead (▾ Documents → Export).';

/** What the page shows now: its title (or the Untitled default), its text and how it is presented. */
export type ShareSurface = {
  title: string; text: string; format?: string; view?: ShareView; edit?: boolean; heading?: false;
  inputs?: InputSnapshot; quiz?: StoredQuizState; previewOpen?: boolean;
};

/** How the reader first sees the document. */
export type ReaderChoices = { view: ShareView; heading: boolean; edit: boolean };

export type ShareContent = {
  title: string;
  text: string;
  format: string;
  /** The current parameter values, where the page has some that a link can carry. */
  snapshot?: InputSnapshot;
  /** Quiz attempts (#327) travel only with the parameters, under the same checkbox. */
  quiz?: StoredQuizState;
  /** What the reader options start with. */
  initial: ReaderChoices;
};

export function shareContent(surface: ShareSurface): ShareContent {
  const format = surface.format ?? 'plain';
  const checked = surface.inputs && inspectInputSnapshot(surface.inputs);
  const snapshot = checked && checked.ok ? checked.snapshot : undefined;
  return {
    title: surface.title,
    text: surface.text,
    format,
    snapshot,
    quiz: snapshot ? storedQuizState(surface.quiz) : undefined,
    initial: {
      view: surface.view ?? (format === 'markdown' ? 'rendered' : 'source'),
      heading: surface.heading !== false,
      edit: surface.edit !== false,
    },
  };
}

/** The full link for these choices; undefined when the document is too large for one. */
export async function makeShareLink(
  { title, text, format, snapshot, quiz }: ShareContent, { view, heading, edit, parameters }: ReaderChoices & { parameters: boolean }, base: () => string,
): Promise<string | undefined> {
  const encoded = await encodeSharePayload({
    title, text, format, view, edit,
    ...(heading ? {} : { heading: false } as const),
    ...(parameters && snapshot ? { inputs: snapshot, ...(quiz ? { quiz } : {}) } : {}),
  }, { inputSnapshots: true, compact: true });
  return encoded.ok ? shareUrl(base(), encoded.payload) : undefined;
}
