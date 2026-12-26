import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { renderActive } from '@vchernoy/remark-active';
import type { createEditDiagnostics } from '../view/edit-diagnostics';
import type { DiagnosticReply } from '../view/edit-diagnostics-protocol';
import { activePressUnavailable, hasQuiz, mayHaveQuiz } from './activepress-copy';

const quiz = readFileSync('docs/examples/quick-quiz.md', 'utf8');

describe('Copy for ActivePress (#508)', () => {
  it('is for Markdown documents with text', () => {
    expect(activePressUnavailable({ text: 'text', format: 'markdown' })).toBe('');
    expect(activePressUnavailable({ text: ' \n', format: 'markdown' })).toBe('The document is empty.');
    expect(activePressUnavailable({ text: 'text', format: 'plain' })).toContain('Markdown');
    expect(activePressUnavailable({ text: 'text' })).toContain('Markdown');
  });

  it('looks closer only at a document that may have a question', () => {
    expect(mayHaveQuiz(quiz)).toBe(true);
    expect(mayHaveQuiz('> 1. :::question{type=number}\r\nx')).toBe(true);
    expect(mayHaveQuiz('Write `:::question` to ask.\n:::questions\n::question')).toBe(false);
  });

  it('asks the parser, and warns when it cannot tell', async () => {
    const checker = (reply: Exclude<DiagnosticReply, { kind: 'ready' }>) =>
      vi.fn(((onReply) => ({ check: () => { onReply(reply); }, stop: () => {} })) as typeof createEditDiagnostics);
    const none = checker({ kind: 'result', messages: [] });
    expect(await hasQuiz('no questions', none)).toBe(false);
    expect(none).not.toHaveBeenCalled();
    // A question shown in a code sample is not a quiz.
    expect(await hasQuiz('```text\n:::question\n```', none)).toBe(false);
    expect(none).toHaveBeenCalledOnce();
    expect(await hasQuiz(quiz, checker({ kind: 'result', messages: [], quiz: true }))).toBe(true);
    expect(await hasQuiz(quiz, checker({ kind: 'result', messages: [{ severity: 'warning', message: 'w' }] }))).toBe(false);
    expect(await hasQuiz(quiz, checker({ kind: 'result', messages: [{ severity: 'error', message: 'e' }] }))).toBe(true);
    expect(await hasQuiz(quiz, checker({ kind: 'unavailable' }))).toBe(true);
  });

  it('warns about what a page without quiz support shows: source text with the answers', () => {
    const { html } = renderActive(quiz, { locale: 'en-US' });
    expect(html).toContain(':::question{type=number}');
    expect(html).toContain('{correct}');
  });
});
