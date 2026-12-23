import { inspectInputSnapshot, type InputSnapshot } from '../editor/input-snapshot';
import { storedQuizState, type StoredQuizState } from '../editor/quiz-state';

/**
 * Internal export payload; not a new share-link or persistence schema. As in share links, current
 * values (`inputs`) are optional and quiz attempts travel only beside them.
 */
export type StandaloneDocument = {
  title: string; text: string; format: 'plain' | 'markdown'; inputs?: InputSnapshot; quiz?: StoredQuizState;
};
export const DATA_SLOT = '<script id="standalone-data" type="application/octet-stream">TYPEBRIDGE_STANDALONE_DATA_V1</script>';
/**
 * In the template of a viewer that reads `inputs`. An older viewer ignores them, so a file with
 * current values is never made from a template without this marker.
 */
export const INPUTS_MARKER = '<meta name="typebridge-standalone-inputs" content="1">';
const LIMIT = 2_000_000;

export function supportsInputs(template: string): boolean {
  return template.includes(INPUTS_MARKER);
}

export function encodeDocument(value: StandaloneDocument): string {
  if (typeof value.title !== 'string' || value.title.length > 150 || typeof value.text !== 'string'
    || (value.format !== 'plain' && value.format !== 'markdown')) throw new Error('Invalid document');
  const checked = value.inputs && inspectInputSnapshot(value.inputs);
  if (checked && !checked.ok) throw new Error('Invalid inputs');
  const quiz = checked ? storedQuizState(value.quiz) : undefined;
  const bytes = new TextEncoder().encode(JSON.stringify({
    title: value.title, text: value.text, format: value.format,
    ...(checked ? { inputs: checked.snapshot, ...(quiz ? { quiz } : {}) } : {}),
  }));
  if (bytes.length > LIMIT) throw new Error('Document exceeds 2 MB');
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The values are checked again here; a file whose values fail keeps its document and says so. */
export function decodeDocument(encoded: string): StandaloneDocument & { inputsRejected?: true } {
  if (encoded.length > Math.ceil(LIMIT / 3) * 4) throw new Error('Document exceeds 2 MB');
  const binary = atob(encoded);
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  if (bytes.length > LIMIT) throw new Error('Document exceeds 2 MB');
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!value || typeof value !== 'object') throw new Error('Invalid document');
  const data = value as Record<string, unknown>;
  if (typeof data.title !== 'string' || data.title.length > 150 || typeof data.text !== 'string'
    || (data.format !== 'plain' && data.format !== 'markdown')) throw new Error('Invalid document');
  const base: StandaloneDocument = { title: data.title, text: data.text, format: data.format };
  if (data.inputs === undefined) return base;
  const checked = inspectInputSnapshot(data.inputs);
  if (!checked.ok) return { ...base, inputsRejected: true };
  const quiz = storedQuizState(data.quiz);
  return { ...base, inputs: checked.snapshot, ...(quiz ? { quiz } : {}) };
}

export function exportStandalone(template: string, value: StandaloneDocument): string {
  if (template.split(DATA_SLOT).length !== 2) throw new Error('Invalid viewer template');
  if (value.inputs && !supportsInputs(template)) throw new Error('This viewer template cannot show current values');
  // Only base64 enters HTML; arbitrary source never becomes executable markup.
  const data = `<script id="standalone-data" type="application/octet-stream">${encodeDocument(value)}</script>`;
  return template.replace(DATA_SLOT, () => data);
}
