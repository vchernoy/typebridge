import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderActive } from '@vchernoy/remark-active';
import { DOCUMENT_EXAMPLES, DOCUMENT_TEMPLATES } from './templates';

const all = [...DOCUMENT_TEMPLATES, ...DOCUMENT_EXAMPLES];

describe('document templates and examples (#390, #568)', () => {
  it.each(all.map(template => [template.id, template] as const))('%s renders without problems and is interactive', async (_id, template) => {
    expect(template.format).toBe('markdown');
    const text = typeof template.text === 'string' ? template.text : await template.text();
    const result = renderActive(text);
    expect(result.messages).toEqual([]);
    expect(result.html).toContain('data-active-input=');
    expect(text.startsWith(`# ${template.id === 'lesson' ? 'The area of a circle' : template.title}\n`)).toBe(true);
    // The copy is already in the editor: no steps for getting it there.
    expect(text).not.toMatch(/paste this/i);
  });

  it('has unique ids and titles', () => {
    expect(new Set(all.map(t => t.id)).size).toBe(all.length);
    expect(new Set(all.map(t => t.title)).size).toBe(all.length);
  });

  it('offers every document in docs/examples, loaded on demand', () => {
    const files = readdirSync(new URL('../../docs/examples', import.meta.url)).filter(name => name.endsWith('.md') && name !== 'README.md');
    expect(DOCUMENT_EXAMPLES.map(example => `${example.id}.md`).sort()).toEqual(files.sort());
    for (const example of DOCUMENT_EXAMPLES) expect(typeof example.text).toBe('function');
  });
});
