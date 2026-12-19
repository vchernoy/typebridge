/** Pure bounded reader state. ActiveMD checks the document's actual shapes and domains on mount. */
import type { InputValue } from '@vchernoy/calc';
import { storedQuizState, type StoredQuizState } from './quiz-state';
export const INPUT_LIMIT = 256;
export const INPUT_BYTES = 64 * 1024;
export type InputFailure = 'malformed' | 'too-large';
export type InputVersion = 1 | 2;

/** Preserve the exact legacy version for numeric snapshots and empty Reset rows. */
export function inputVersion(values: readonly (readonly [string, InputValue])[]): InputVersion {
  return values.some(([, value]) => typeof value !== 'number') ? 2 : 1;
}

export function inspectInputs(value: unknown): { ok: true; inputs: Map<string, InputValue> } | { ok: false; reason: InputFailure } {
  if (!Array.isArray(value)) return { ok: false, reason: 'malformed' };
  if (value.length > INPUT_LIMIT) return { ok: false, reason: 'too-large' };
  let arraySlots = 0, nodes = 0;
  let failure: InputFailure = 'malformed';
  const tooLarge = () => { failure = 'too-large'; return false; };
  // Validate before serialization. Count each occurrence, including repeated references.
  // No toJSON or prototype lookups through field names. Arrays preserve order and duplicates.
  function valid(item: unknown, depth: number): item is InputValue {
    if (depth > 32 || ++nodes > 8192) return tooLarge();
    if (typeof item === 'number') return Number.isFinite(item);
    if (item === null || typeof item !== 'object') return false;
    if (Array.isArray(item)) {
      arraySlots += item.length;
      if (item.length > 256 || arraySlots > 2000) return tooLarge();
      if (Reflect.ownKeys(item).length !== item.length + 1) return false;
      for (let i = 0; i < item.length; i++) if (!valid(Object.getOwnPropertyDescriptor(item, i)?.value, depth + 1)) return false;
      return true;
    }
    if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return false;
    const keys = Object.keys(item);
    if (!keys.length || Reflect.ownKeys(item).length !== keys.length) return false;
    if (keys.length > 256) return tooLarge();
    for (const key of keys) {
      if (key.length > 128) return tooLarge();
      if (!key || !valid(Object.getOwnPropertyDescriptor(item, key)?.value, depth + 1)) return false;
    }
    return true;
  }
  const inputs = new Map<string, InputValue>();
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !entry[0] || inputs.has(entry[0])) return { ok: false, reason: 'malformed' };
    if (entry[0].length > 128) return { ok: false, reason: 'too-large' };
    if (!valid(entry[1], 0)) return { ok: false, reason: failure };
    inputs.set(entry[0], typeof entry[1] === 'number' ? entry[1] : structuredClone(entry[1]));
  }
  if (new TextEncoder().encode(JSON.stringify([...inputs])).byteLength > INPUT_BYTES) return { ok: false, reason: 'too-large' };
  return { ok: true, inputs };
}
export function readerInputs(value: unknown): Map<string, InputValue> | undefined {
  const result = inspectInputs(value);
  return result.ok ? result.inputs : undefined;
}

/** `quiz` (#327) is optional: older rows lack it and older builds ignore it. */
export type InputRecord = { id: string; version: InputVersion; revision: number; inputs: [string, InputValue][]; quiz?: StoredQuizState };
/** Invalid or oversized quiz state does not invalidate reader inputs. */
export function inputRecord(value: unknown, id: string): InputRecord | undefined {
  if (!value || typeof value !== 'object') return;
  const row = value as InputRecord;
  if (row.id !== id || id.length > 137 || !Number.isSafeInteger(row.revision) || row.revision < 1 || !readerInputs(row.inputs) || row.version !== inputVersion(row.inputs)) return;
  const { version, revision, inputs } = row;
  if (new TextEncoder().encode(JSON.stringify({ id, version, revision, inputs })).byteLength > INPUT_BYTES) return;
  const quiz = row.quiz === undefined ? undefined : storedQuizState(row.quiz);
  return { id, version, revision, inputs, ...(quiz ? { quiz } : {}) };
}
