/** Common bounded snapshot retention for ordinary and encrypted shared documents. */
export const NEWEST_KEPT = 10;
export const VERSIONS_MAX = 30;
export const VERSIONS_MAX_BYTES = 5 * 1024 * 1024;

/**
 * The versions to drop, given all of one document's, newest first: keep the newest 10, then the
 * last of each day, at most 30 and 5 MB together. The newest is always kept.
 */
export function versionsToDrop<T extends { savedAt: number; size: number }>(newestFirst: readonly T[], dayKey: (savedAt: number) => string = (time) => new Date(time).toDateString()): T[] {
  let count = 0, bytes = 0, day = '', full = false;
  return newestFirst.filter((version, index) => {
    const its = dayKey(version.savedAt);
    const lastOfDay = its !== day;
    day = its;
    if (index >= NEWEST_KEPT && !lastOfDay) return true;
    full ||= index > 0 && (count >= VERSIONS_MAX || bytes + version.size > VERSIONS_MAX_BYTES);
    if (full) return true;
    count++; bytes += version.size;
    return false;
  });
}


/** Shared recovery-copy presentation; opening history never edits the existing document. */
export function formatVersionDate(time: number): string {
  return new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function recoveryVersionContent(version: { title: string; text: string; format?: 'plain' | 'markdown'; savedAt: number }) {
  return { title: `${version.title} (${formatVersionDate(version.savedAt)})`, text: version.text, format: version.format ?? 'plain' };
}
