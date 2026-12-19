import type { InputValue } from '@vchernoy/calc';
import { INPUT_BYTES, inspectInputs, type InputVersion } from './reader-values';
export type InputSnapshot = { version: InputVersion; values: readonly (readonly [string, InputValue])[] };
export type SnapshotFailure = 'malformed' | 'too-large' | 'version';

export function captureInputs(inputs: ReadonlyMap<string, InputValue>) {
  return snapshotOf([...inputs]);
}

export function inspectInputSnapshot(value: unknown): { ok: true; snapshot: InputSnapshot } | { ok: false; reason: SnapshotFailure } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'malformed' };
  const raw = value as Record<string, unknown>;
  if (!Number.isSafeInteger(raw.version) || (raw.version as number) < 1) return { ok: false, reason: 'malformed' };
  if (raw.version !== 1 && raw.version !== 2 && raw.version !== 3) return { ok: false, reason: 'version' };
  return snapshotOf(raw.values, raw.version);
}

function snapshotOf(pairs: unknown, expected?: InputVersion): ReturnType<typeof inspectInputSnapshot> {
  const result = inspectInputs(pairs);
  if (!result.ok) return result;
  const values = [...result.inputs];
  const version = result.version;
  if (expected !== undefined && expected !== version) return { ok: false, reason: 'malformed' };
  const snapshot: InputSnapshot = { version, values };
  if (new TextEncoder().encode(JSON.stringify(snapshot)).byteLength > INPUT_BYTES) return { ok: false, reason: 'too-large' };
  return { ok: true, snapshot };
}
