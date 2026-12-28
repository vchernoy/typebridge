/** Controlled restore incarnation (#692). Non-secret, independent Worker
 * configuration; no runtime path writes this singleton or repairs old data.
 * A coordinated restore must freeze/drain old workers before rotation. */
export const validLiveIncarnation = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
export const liveIncarnationCurrent = 'EXISTS (SELECT 1 FROM live_share_incarnation WHERE singleton = 1 AND incarnation = ?)';
