import { describe, expect, it } from 'vitest';
import { declaresInputs, exportJson, exportValuesSummary, includedValues, parseImportFile, safeFilename } from './export-import';

describe('export/import formats', () => {
  it('makes file-system-safe names and keeps Cyrillic', () => {
    expect(safeFilename('Русский пост')).toBe('Русский пост');
    expect(safeFilename(' a/b\\c:d*e?f"g<h>i|j ')).toBe('a-b-c-d-e-f-g-h-i-j');
    expect(safeFilename('tab\there')).toBe('tab-here');
    expect(safeFilename('   ')).toBe('document');
    expect(safeFilename('x'.repeat(100))).toHaveLength(80);
  });

  it('round-trips a TypeBridge JSON export', () => {
    const json = exportJson('Заметка', 'Привет, мир!\nВторая строка.');
    expect(JSON.parse(json)).toEqual({ format: 'typebridge-draft', version: 1, draft: { format: 'plain', title: 'Заметка', text: 'Привет, мир!\nВторая строка.' } });
    expect(parseImportFile('backup.typebridge.json', json)).toEqual({ format: 'plain', title: 'Заметка', text: 'Привет, мир!\nВторая строка.' });
  });

  it('keeps Markdown and treats old JSON as plain', () => {
    expect(parseImportFile('x.json', exportJson('T', '# title', 'markdown'))).toEqual({ title: 'T', text: '# title', format: 'markdown' });
    expect(parseImportFile('x.json', JSON.stringify({ format: 'typebridge-draft', version: 1, draft: { title: 'Old', text: 'old' } }))).toEqual({ title: 'Old', text: 'old', format: 'plain' });
  });

  it('imports .txt with the file name as title', () => {
    expect(parseImportFile('Пост.txt', 'текст 🙂')).toEqual({ format: 'plain', title: 'Пост', text: 'текст 🙂' });
    expect(parseImportFile('  .txt', 'x').title).toBe('Imported document');
    expect(parseImportFile('a'.repeat(200) + '.txt', 'x').title).toHaveLength(150);
  });

  it('imports .md and .markdown as Markdown documents', () => {
    expect(parseImportFile('Урок.md', '# Заголовок')).toEqual({ format: 'markdown', title: 'Урок', text: '# Заголовок' });
    expect(parseImportFile('notes.MARKDOWN', 'x')).toEqual({ format: 'markdown', title: 'notes', text: 'x' });
  });

  it('rejects other files and foreign JSON', () => {
    expect(() => parseImportFile('notes.docx', 'x')).toThrow('Choose a .txt, .md or .typebridge.json file');
    expect(() => parseImportFile('x.json', '{"format":"other"}')).toThrow('Not a supported TypeBridge document');
    expect(() => parseImportFile('x.json', JSON.stringify({ format: 'typebridge-draft', version: 2, draft: { title: 't', text: 'x' } }))).toThrow('Not a supported');
    expect(() => parseImportFile('x.json', 'not json')).toThrow();
  });
});

describe('values in an interactive HTML export', () => {
  const numbers = { version: 1 as const, values: [['x', 7], ['y', 2]] as [string, number][] };
  const quiz = { version: 1 as const, groups: [] };

  it('says what goes into the file for each choice', () => {
    expect(exportValuesSummary({ inputs: numbers }, false)).toBe('The file contains the document’s title and text. It starts with the author’s values, without your 2 current parameters.');
    expect(exportValuesSummary({ inputs: numbers }, true)).toBe('The file contains the document’s title and text, and your 2 current parameters. Anyone with the file can read them. Reset inputs in the file returns to the author’s values.');
    expect(exportValuesSummary({ inputs: { version: 1, values: [['x', 7]] }, quiz }, true)).toContain('your 1 current parameter and current quiz answers and results.');
    expect(exportValuesSummary({ inputs: { version: 1, values: [] }, quiz }, false)).toContain('author’s values and fresh quizzes, without your current quiz answers and results.');
  });

  it('warns about text fields only when they go into the file', () => {
    const text = { inputs: { version: 3 as const, values: [['name', 'Ann']] as [string, string][] } };
    expect(exportValuesSummary(text, true)).toContain('text fields');
    expect(exportValuesSummary(text, false)).not.toContain('text fields');
    expect(exportValuesSummary({ inputs: numbers }, true)).not.toContain('text fields');
  });

  it('has nothing to choose without values or attempts', () => {
    expect(exportValuesSummary({ inputs: { version: 1, values: [] } }, true)).toBe('');
    expect(exportValuesSummary({}, true)).toBe('');
  });

  it('finds declared inputs and quiz questions in unrendered source', () => {
    expect(declaresInputs('# T\n\n```calc\na = 1\n\ninput x = 2 in 0..10\n```')).toBe(true);
    expect(declaresInputs('> ~~~~ calc\n> input x = 2\n> ~~~~')).toBe(true);
    expect(declaresInputs('Intro\n\n:::question{type=number}\n1 + 1?\n:::')).toBe(true);
    expect(declaresInputs('')).toBe(false);
    expect(declaresInputs('input your name here')).toBe(false);
    expect(declaresInputs('```calc\ny = 3\n```\n\ninput your name here')).toBe(false);
    expect(declaresInputs('```text\ninput x = 2\n```')).toBe(false);
  });

  it('finds a calc fence that starts on a list item line (#598)', () => {
    expect(declaresInputs('- ```calc\n  input x = 2\n  ```')).toBe(true);
    expect(declaresInputs('> 1. ~~~calc\n>    input x = 2\n>    ~~~')).toBe(true);
    expect(declaresInputs('- ```calc\r\n  y = 2\r\n  ```\r\n- input x = 2')).toBe(false);
  });

  it('skips examples inside other code fences (#598)', () => {
    expect(declaresInputs('````markdown\n```calc\ninput x = 2\n```\n````')).toBe(false);
    expect(declaresInputs('~~~\n:::question{type=number}\n:::\n~~~')).toBe(false);
    expect(declaresInputs('```calc-example\ninput x = 2\n```')).toBe(false);
    expect(declaresInputs('```text\nexample\n```\n\n```calc\ninput x = 2\n```')).toBe(true);
    // An unclosed fence ends with its container, so what follows still counts.
    expect(declaresInputs('> ```text\n> example\n\n:::question{type=number}\n:::')).toBe(true);
    expect(declaresInputs('- ```text\n  example\n\n:::question{type=number}\n:::')).toBe(true);
    expect(declaresInputs('```inline``` input x\n\n```calc\ninput x = 2\n```')).toBe(true);
  });

  it('names the values a started quiz keeps beside the current ones (#598)', () => {
    const started = { version: 1 as const, groups: [
      { group: 'a', fingerprint: 'f', status: 'started' as const, inputs: [['x', 2], ['y', 2], ['seed', 40]] as [string, number][], responses: [] },
    ] };
    const values = { inputs: numbers, quiz: started };
    expect(exportValuesSummary(values, true)).toContain('quiz answers and results. Started quizzes keep their older x = 2. Anyone with the file');
    expect(exportValuesSummary(values, false)).not.toContain('older');
    expect(includedValues(values)).toEqual(['x = 7', 'y = 2', 'x = 2 (older value, kept by a started quiz)', 'seed = 40 (drawn for a started quiz)']);
    expect(includedValues({ inputs: numbers })).toEqual(['x = 7', 'y = 2']);
  });
});
