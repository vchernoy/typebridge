/**
 * Live Share owner controls: Save Back, the only action that writes the private original. The owner
 * reviews the changes first, and only the reviewed shared revision is written over the reviewed
 * original; nothing is retried.
 */
import { AccountError, LiveSaveBackAcknowledgementError } from '../account/client';
import {
  LiveSaveBackError, readConfirmedOriginal, saveReviewedLiveRevisionBack, type ConfirmedOriginal, type OwnerAccount, type ReviewedLiveRevision,
} from '../account/live-share-document';
import { documentVersionComparison } from './history-dialog';
import type { AskOwner, LiveOwnerAction } from './live-owner-action-gate';
import type { LiveOwnerInspection } from './live-owner-inspection';
import type { LiveOwnerLifetime } from './live-owner-lifetime';

/** Shown when the texts are too large to compare. */
const PREVIEW_CHARS = 100_000;

/** What the owner reviews: both titles and revisions, and the changes in the text. */
function reviewMessage(doc: Document, original: ConfirmedOriginal, shared: ReviewedLiveRevision): HTMLElement {
  const paragraph = (text: string): HTMLElement => {
    const made = doc.createElement('p');
    made.textContent = text;
    return made;
  };
  const textBox = (): HTMLElement => {
    const made = doc.createElement('div');
    made.className = 'history-text';
    return made;
  };
  const comparison = documentVersionComparison(doc, original.content, shared.content);
  const changes = textBox();
  changes.append(...comparison.nodes);
  const message = doc.createElement('div');
  message.append(
    paragraph(`Replace the saved original “${original.content.title}”, revision ${original.revision}, with published shared revision ${shared.identity.revision} (“${shared.content.title}”). Local unpublished edits are not included. Struck through is original text; underlined is shared text.`),
    paragraph(comparison.summary),
    changes,
  );
  if (!comparison.highlighted) {
    const preview = textBox();
    preview.textContent = shared.content.text.slice(0, PREVIEW_CHARS);
    message.append(
      paragraph('These documents are too large for a full highlighted comparison. Here is the beginning of the reviewed shared revision. Cancel if you have not inspected the full document.'),
      preview,
    );
  }
  return message;
}

function failureText(error: unknown): string {
  if (error instanceof LiveSaveBackAcknowledgementError) return 'Save Back acknowledgement unknown. The original may already be updated; reread it before any new Save Back.';
  if (error instanceof LiveSaveBackError || (error instanceof AccountError && error.status === 409)) return 'Shared copy or original changed. No stale revision will be retried; review both again.';
  return 'Could not confirm Save Back. Reread the original before trying again.';
}

export function createLiveOwnerSaveBack(deps: {
  document: Document;
  account: OwnerAccount;
  originalId: string;
  lifetime: Pick<LiveOwnerLifetime, 'active' | 'ensure' | 'signal'>;
  inspection: Pick<LiveOwnerInspection, 'revision'>;
  ask: AskOwner;
  tell: (text: string) => void;
}): LiveOwnerAction {
  const { account, lifetime, tell } = deps;
  return async opener => {
    const { reviewed } = await deps.inspection.revision();
    const original = await readConfirmedOriginal(account, deps.originalId);
    lifetime.ensure();
    const before = original.content, after = reviewed.content;
    if (before.title === after.title && before.text === after.text && before.format === after.format) {
      tell(`Original already matches published shared revision ${reviewed.identity.revision}. No write needed.`);
      return;
    }
    if (!await deps.ask(opener, 'Save reviewed shared revision back?', reviewMessage(deps.document, original, reviewed), 'Save Back')) return;
    try {
      const revision = await saveReviewedLiveRevisionBack(account, reviewed, original, lifetime.signal, lifetime.active);
      lifetime.ensure();
      tell(`Original saved as revision ${revision}. Only the reviewed shared revision was applied.`);
    } catch (error) {
      tell(failureText(error));
    }
  };
}
