import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InputSnapshot } from '../editor/input-snapshot';
import type { StoredQuizState } from '../editor/quiz-state';
import { shareContent, type ShareSurface } from './share-content';
import { createShareParameters, parametersOffer, type ShareParametersOptions } from './share-parameters';
import { asTest, testDocument } from './test-elements';

const inputs: InputSnapshot = { version: 1, values: [['x', 2]] };
const none: InputSnapshot = { version: 1, values: [] };
const quiz: StoredQuizState = { version: 1, groups: [{ group: 'g', fingerprint: 'f', status: 'started', inputs: [['x', 1]], responses: [] }] };

beforeEach(() => { vi.stubGlobal('document', testDocument); });
afterEach(() => { vi.unstubAllGlobals(); });

function setup(surface: Partial<ShareSurface>, options: ShareParametersOptions = {}) {
  const parameters = createShareParameters(shareContent({ title: '', text: '', format: 'markdown', ...surface }), options);
  const shown = parameters.elements.map(asTest);
  const box = shown[0]?.find('share-inputs');
  const choose = (included: boolean): void => {
    box!.checked = included;
    box!.dispatchEvent(new Event('change'));
  };
  return { parameters, choose, text: () => shown.at(-1)?.textContent, count: shown.length };
}

describe('parametersOffer', () => {
  it.each([
    [{ format: 'markdown', snapshot: inputs }, 'choice', 'choice'],
    [{ format: 'markdown', snapshot: none }, 'choice', 'nothing'],
    [{ format: 'markdown', snapshot: none, quiz }, 'choice', 'choice'],
    [{ format: 'markdown' }, 'nothing', 'missing'],
    [{ format: 'plain' }, 'nothing', 'nothing'],
  ])('%o: %s, or %s where the page explains missing values', (content, offer, explained) => {
    expect(parametersOffer(content)).toBe(offer);
    expect(parametersOffer(content, true)).toBe(explained);
  });
});

describe('createShareParameters', () => {
  it('leaves the values out until the person includes them', () => {
    const { parameters, choose, text } = setup({ inputs, quiz });
    expect(parameters.included()).toBe(false);
    expect(parameters.values()).toBeUndefined();
    const seen: unknown[] = [];
    parameters.onChange(() => { seen.push([...parameters.values() ?? []], text()); });
    choose(true);
    choose(false);
    // The summary already tells the new choice when the dialog hears of it.
    expect(seen).toEqual([
      [['x', 2]], 'Readers start with your 1 current parameter and current quiz answers and results. Started quizzes keep their older x = 1.',
      [], 'Readers start with the author’s values and fresh quizzes, not your 1 current parameter and current quiz answers and results.',
    ]);
  });

  it('warns that text fields are shared', () => {
    expect(setup({ inputs: { version: 3, values: [['name', 'Ann']] } }).text()).toContain('share text fields with everyone who has the link');
    expect(setup({ inputs }).text()).not.toContain('text fields');
  });

  it('says why there are no values, without a checkbox', () => {
    const closed = setup({}, { explainMissing: true });
    expect(closed.count).toBe(1);
    expect(closed.text()).toContain('open Preview before sharing');
    expect(setup({}, { explainMissing: true, previewOpen: true }).text()).toContain('Preview is still loading');
    expect(setup({}).count).toBe(0);
  });
});
