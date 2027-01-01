/**
 * Share → Include current parameters: whether readers start with the values shown now, and what that
 * means for this document. Off by default: then readers start with the author's values.
 */
import type { InputValue } from '@vchernoy/calc';
import { olderQuizValuesText, quizStartValues } from '../editor/quiz-state';
import type { ShareContent } from './share-content';

export type ShareParametersOptions = {
  /** Say why there are no values to include, and show no checkbox that would change nothing. */
  explainMissing?: boolean;
  /** Preview is open, so its values should have been there. */
  previewOpen?: boolean;
};

export type ShareParameters = {
  /** The checkbox with its summary, only a note about missing values, or nothing. */
  elements: HTMLElement[];
  included: () => boolean;
  /** The values readers start with; undefined for the author's. */
  values: () => ReadonlyMap<string, InputValue> | undefined;
  /** Calls `run` whenever the person changes the choice. */
  onChange: (run: () => void) => void;
};

/**
 * Which values the reader sees first, for the current state of Include current parameters (#568).
 * `older` names the values a started quiz brings along that are no longer the current ones (#598).
 */
export function shareValuesSummary(count: number, quiz: boolean, included: boolean, older: readonly string[] = []): string {
  const yours = [
    ...(count ? [`${count} current parameter${count === 1 ? '' : 's'}`] : []),
    ...(quiz ? ['current quiz answers and results'] : []),
  ].join(' and ');
  if (!yours) return 'This document has no current parameters to include.';
  return included ? `Readers start with your ${yours}.${olderQuizValuesText(older)}` : `Readers start with the author’s values${quiz ? ' and fresh quizzes' : ''}, not your ${yours}.`;
}

/** What the dialog offers about parameters: the choice, a note that the values are missing, or nothing. */
export function parametersOffer({ format, snapshot, quiz }: Pick<ShareContent, 'format' | 'snapshot' | 'quiz'>, explainMissing = false): 'choice' | 'missing' | 'nothing' {
  if (snapshot) return !explainMissing || snapshot.values.length || quiz ? 'choice' : 'nothing';
  return explainMissing && format === 'markdown' ? 'missing' : 'nothing';
}

export function createShareParameters(content: ShareContent, options: ShareParametersOptions): ShareParameters {
  const { snapshot, quiz } = content;
  const include = document.createElement('input');
  include.type = 'checkbox';
  include.id = 'share-inputs';
  const label = document.createElement('label');
  label.className = 'share-option';
  label.append(include, ' Include current parameters');
  const summary = document.createElement('p');
  summary.id = 'share-inputs-summary';
  summary.setAttribute('aria-live', 'polite');
  include.setAttribute('aria-describedby', summary.id);

  const { older } = quizStartValues(quiz, snapshot?.values ?? []);
  const describe = (): void => {
    if (!snapshot) return;
    summary.textContent = shareValuesSummary(snapshot.values.length, !!quiz, include.checked, older)
      + (snapshot.version === 3 ? ' Included parameters share text fields with everyone who has the link.' : '');
  };
  describe();
  const offer = parametersOffer(content, options.explainMissing);
  if (offer === 'missing') {
    summary.textContent = 'Readers start with the author’s values. ' + (options.previewOpen
      ? 'Current ones are unavailable: Preview is still loading or could not read them.'
      : 'To include current ones, open Preview before sharing.');
  }

  return {
    elements: offer === 'choice' ? [label, summary] : offer === 'missing' ? [summary] : [],
    included: () => include.checked,
    values: () => (include.checked && snapshot ? new Map(snapshot.values) : undefined),
    onChange: (run) => {
      include.addEventListener('change', () => {
        describe();
        run();
      });
    },
  };
}
