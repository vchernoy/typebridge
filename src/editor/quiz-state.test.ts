import { describe, expect, it } from 'vitest';
import { olderQuizValuesText, QUIZ_GROUP_LIMIT, QUIZ_STATE_BYTES, quizStartValues, sameQuizState, storedQuizState } from './quiz-state';
import { inputRecord } from './reader-values';
const checked = { group: 'q1', fingerprint: 'f1', status: 'checked', inputs: [['price', 40]], responses: [{ questionId: 'a', type: 'number', text: '120' }] };
const started = { group: 'q2', fingerprint: 'f2', status: 'started', inputs: [['seed', 7]], responses: [{ questionId: 'b', type: 'single', choices: [] }] };
const idle = { group: 'q3', fingerprint: 'f3', status: 'idle', inputs: [], responses: [] };
describe('stored quiz state envelope (#327)', () => {
  it('keeps started and checked groups as a detached plain copy and drops Not started ones', () => {
    const source = { version: 1, groups: [checked, idle, started] };
    const stored = storedQuizState(source);
    expect(stored).toEqual({ version: 1, groups: [checked, started] });
    (source.groups[0].inputs[0] as [string, number])[1] = 99;
    expect(stored?.groups[0].inputs).toEqual([['price', 40]]);
  });
  it('treats an all-idle or empty state as nothing to keep, as after Reset', () => {
    expect(storedQuizState({ version: 1, groups: [idle] })).toBeUndefined();
    expect(storedQuizState({ version: 1, groups: [] })).toBeUndefined();
  });
  it.each([undefined, null, [], 'x', { version: 2, groups: [checked] }, { version: 1 }, { version: 1, groups: {} },
    { version: 1, groups: [null] }, { version: 1, groups: [{ ...checked, status: 'graded' }] }, { version: 1, groups: [{ ...checked, group: '' }] },
    { version: 1, groups: [{ ...checked, fingerprint: 3 }] }, { version: 1, groups: [{ ...checked, inputs: 'x' }] },
    { version: 1, groups: [{ ...checked, responses: undefined }] }, { version: 1, groups: [checked, checked] },
    { version: 1, groups: [{ ...checked, group: 'g'.repeat(129) }] }].map(value => [value]))('refuses malformed or unknown-version state %j', value => {
    expect(storedQuizState(value)).toBeUndefined();
  });
  it('bounds groups and UTF-8 bytes and survives cyclic or throwing objects', () => {
    const many = Array.from({ length: QUIZ_GROUP_LIMIT + 1 }, (_, i) => ({ ...checked, group: 'g' + i }));
    expect(storedQuizState({ version: 1, groups: many })).toBeUndefined();
    expect(storedQuizState({ version: 1, groups: many.slice(0, QUIZ_GROUP_LIMIT) })?.groups).toHaveLength(QUIZ_GROUP_LIMIT);
    const big = { ...checked, responses: [{ questionId: 'a', type: 'number', text: 'ж'.repeat(QUIZ_STATE_BYTES / 2) }] };
    expect(storedQuizState({ version: 1, groups: [big] })).toBeUndefined();
    const cyclic: unknown[] = []; cyclic.push(cyclic);
    expect(storedQuizState({ version: 1, groups: [{ ...checked, responses: cyclic }] })).toBeUndefined();
    const hostile = { version: 1, get groups() { throw new Error('no'); } };
    expect(storedQuizState(hostile)).toBeUndefined();
  });
  it('compares stored states by value', () => {
    expect(sameQuizState(undefined, undefined)).toBe(true);
    expect(sameQuizState(storedQuizState({ version: 1, groups: [checked] }), storedQuizState({ version: 1, groups: [checked, idle] }))).toBe(true);
    expect(sameQuizState(storedQuizState({ version: 1, groups: [checked] }), undefined)).toBe(false);
  });
});
describe('values kept by started quizzes (#598)', () => {
  const quiz = storedQuizState({ version: 1, groups: [checked, started, { ...started, group: 'q4', inputs: [['price', 40], ['rate', -0]] }] });
  it('separates values that differ from the current ones from numbers drawn at Start', () => {
    expect(quizStartValues(quiz, [['price', 60], ['rate', 0], ['name', 'Ann']])).toEqual({ older: ['price = 40'], drawn: ['seed = 7'] });
    expect(quizStartValues(quiz, [['price', 40], ['rate', 0]])).toEqual({ older: [], drawn: ['seed = 7'] });
    expect(quizStartValues(undefined, [['price', 60]])).toEqual({ older: [], drawn: [] });
  });
  it('says nothing when a quiz has no older values', () => {
    expect(olderQuizValuesText([])).toBe('');
    expect(olderQuizValuesText(['price = 40', 'x = 1'])).toBe(' Started quizzes keep their older price = 40, x = 1.');
  });
});
describe('reader-state rows with quiz state', () => {
  const id = 'editable:doc';
  it('keeps valid quiz state beside the numeric inputs and accepts older rows without it', () => {
    expect(inputRecord({ id, version: 1, revision: 2, inputs: [['x', 1]] }, id)).toEqual({ id, version: 1, revision: 2, inputs: [['x', 1]] });
    expect(inputRecord({ id, version: 1, revision: 2, inputs: [['x', 1]], quiz: { version: 1, groups: [checked] } }, id))
      .toEqual({ id, version: 1, revision: 2, inputs: [['x', 1]], quiz: { version: 1, groups: [checked] } });
  });
  it('leaves out invalid quiz state instead of discarding the numeric inputs', () => {
    for (const quiz of [{ version: 9, groups: [checked] }, 'x', { version: 1, groups: [idle] }]) {
      expect(inputRecord({ id, version: 1, revision: 3, inputs: [['x', 1]], quiz }, id)).toEqual({ id, version: 1, revision: 3, inputs: [['x', 1]] });
    }
    expect(inputRecord({ id, version: 1, revision: 3, inputs: 'x', quiz: { version: 1, groups: [checked] } }, id)).toBeUndefined();
  });
});
