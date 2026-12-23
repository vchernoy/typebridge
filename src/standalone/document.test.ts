import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { InputSnapshot } from '../editor/input-snapshot';
import type { StoredQuizState } from '../editor/quiz-state';
import { DATA_SLOT, decodeDocument, encodeDocument, exportStandalone, INPUTS_MARKER, supportsInputs } from './document';
const doc = { title: 'Unicode 🖥️', text: 'café 日本語 </script><script>globalThis.pwned=1</script> $&', format: 'markdown' as const };
describe('standalone document data', () => {
  it('round trips arbitrary text through an inert base64 slot without markup or replacement expansion', () => {
    const encoded = encodeDocument(doc);
    expect(encoded).toMatch(/^[A-Za-z0-9+/]*={0,2}$/); expect(decodeDocument(encoded)).toEqual(doc);
    const html = exportStandalone('before' + DATA_SLOT + 'after', doc);
    expect(html).not.toContain(doc.text); expect(html).toBe(`before<script id="standalone-data" type="application/octet-stream">${encoded}</script>after`);
  });
  it('requires exactly one slot and leaves the reusable template untouched', () => {
    const template = 'before' + DATA_SLOT + 'after';
    expect(exportStandalone(template, doc)).not.toBe(exportStandalone(template, { ...doc, text: 'Different' }));
    expect(template).toContain(DATA_SLOT);
    expect(() => exportStandalone('no slot', doc)).toThrow();
    expect(() => exportStandalone(DATA_SLOT + DATA_SLOT, doc)).toThrow();
  });
  it('rejects invalid, oversized and non-UTF8 payloads before rendering', () => {
    expect(() => encodeDocument({ ...doc, title: 'a'.repeat(151) })).toThrow();
    expect(() => encodeDocument({ ...doc, text: 'a'.repeat(2_000_001) })).toThrow();
    expect(() => decodeDocument('a'.repeat(2_666_669))).toThrow();
    expect(() => decodeDocument('/w==')).toThrow();
    expect(() => decodeDocument(btoa('{"title":"x","text":"x","format":"html"}'))).toThrow();
  });
});

describe('current values in a standalone document', () => {
  const inputs: InputSnapshot = { version: 3, values: [['x', 7], ['name', 'Ann </script> 🖥️'], ['picks', [5, 10]]] };
  const quiz: StoredQuizState = { version: 1, groups: [{ group: 'q', fingerprint: 'f', status: 'checked', inputs: [['seed', 3]], responses: ['4'] }] };
  /** An encoded payload no exporter would write. */
  const raw = (extra: object) => btoa(JSON.stringify({ title: 'x', text: 'x', format: 'markdown', ...extra }));

  it('round trips a snapshot and its quiz attempts', () => {
    expect(decodeDocument(encodeDocument({ ...doc, inputs, quiz }))).toEqual({ ...doc, inputs, quiz });
  });
  it('writes no value fields unless asked, and never quiz attempts alone', () => {
    expect(Object.keys(JSON.parse(atob(encodeDocument({ ...doc, title: 'x', text: 'x' }))))).toEqual(['title', 'text', 'format']);
    expect(decodeDocument(encodeDocument({ ...doc, quiz }))).toEqual(doc);
  });
  it('refuses to export values the snapshot format rejects', () => {
    expect(() => encodeDocument({ ...doc, inputs: { version: 1, values: [['x', Infinity]] } })).toThrow();
    expect(() => encodeDocument({ ...doc, inputs: { version: 1, values: [['x', 'text']] } })).toThrow();
  });
  it('checks values again on opening: bad values keep the document and are reported', () => {
    for (const bad of [null, [], { version: 1, values: [['x', 'text']] }, { version: 9, values: [] }, { version: 1, values: [['x', 1], ['x', 2]] }]) {
      expect(decodeDocument(raw({ inputs: bad, quiz }))).toEqual({ title: 'x', text: 'x', format: 'markdown', inputsRejected: true });
    }
    // Quiz attempts are optional beside values, as in share links.
    expect(decodeDocument(raw({ inputs: { version: 1, values: [['x', 7]] }, quiz: { version: 2 } }))).toEqual({ title: 'x', text: 'x', format: 'markdown', inputs: { version: 1, values: [['x', 7]] } });
  });
  it('never puts values into the template of a viewer that would ignore them', () => {
    const older = 'before' + DATA_SLOT + 'after';
    const template = INPUTS_MARKER + older;
    expect(supportsInputs(older)).toBe(false); expect(supportsInputs(template)).toBe(true);
    expect(() => exportStandalone(older, { ...doc, inputs })).toThrow();
    expect(exportStandalone(older, doc)).toContain(encodeDocument(doc));
    expect(exportStandalone(template, { ...doc, inputs })).toContain(encodeDocument({ ...doc, inputs }));
  });
  it('the build script writes the same slot and marker', () => {
    const script = readFileSync('scripts/build-standalone.mjs', 'utf8');
    expect(script).toContain(DATA_SLOT); expect(script).toContain(INPUTS_MARKER);
  });
});
