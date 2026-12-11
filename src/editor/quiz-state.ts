/**
 * Bounded host envelope for ActiveMD quiz state (#327); no browser, storage or renderer dependencies.
 * ActiveMD owns the meaning: it validates every group again on restore (fingerprint, snapshot,
 * responses) and drops what does not fit. This check only keeps stored/shared data small, plain
 * JSON and of a version this build knows, so it never stores or forwards arbitrary objects.
 */
/** Same byte budget as a numeric input snapshot. */
export const QUIZ_STATE_BYTES = 64 * 1024;
/** More quiz groups than any reasonable document; ActiveMD's own bound is far larger. */
export const QUIZ_GROUP_LIMIT = 64;
const STATUSES = new Set(['idle', 'started', 'checked']);
/** One saved group as ActiveMD's `QuizGroupState`; the runtime re-validates its contents. */
export type StoredQuizGroup = {
  group: string; fingerprint: string; status: 'started' | 'checked';
  inputs: [string, number][]; responses: unknown[];
};
export type StoredQuizState = { version: 1; groups: StoredQuizGroup[] };

/**
 * The groups worth keeping: Not started groups are dropped (restoring them changes nothing), so an
 * all-idle state, for example after Reset, is `undefined`. Malformed, unknown-version or oversized
 * state is `undefined` as a whole; it never fails the document or the numeric inputs beside it.
 */
export function storedQuizState(value: unknown): StoredQuizState | undefined {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const raw = value as Record<string, unknown>;
    if (raw.version !== 1 || !Array.isArray(raw.groups) || raw.groups.length > QUIZ_GROUP_LIMIT) return;
    const groups: StoredQuizGroup[] = [];
    const seen = new Set<string>();
    for (const entry of raw.groups as unknown[]) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
      const group = entry as Record<string, unknown>;
      if (typeof group.group !== 'string' || !group.group || group.group.length > 128 || seen.has(group.group)
        || typeof group.fingerprint !== 'string' || !group.fingerprint || group.fingerprint.length > 256
        || typeof group.status !== 'string' || !STATUSES.has(group.status)
        || !Array.isArray(group.inputs) || !Array.isArray(group.responses)) return;
      seen.add(group.group);
      if (group.status === 'idle') continue;
      groups.push({ group: group.group, fingerprint: group.fingerprint, status: group.status as StoredQuizGroup['status'],
        inputs: group.inputs as [string, number][], responses: group.responses as unknown[] });
    }
    if (!groups.length) return;
    // A JSON round trip detaches the copy from runtime/IndexedDB objects and rejects non-JSON values.
    const json = JSON.stringify({ version: 1, groups });
    if (new TextEncoder().encode(json).byteLength > QUIZ_STATE_BYTES) return;
    return JSON.parse(json) as StoredQuizState;
  } catch { return; }
}

/** Equal stored states, for skipping writes that change nothing. */
export function sameQuizState(a: StoredQuizState | undefined, b: StoredQuizState | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
