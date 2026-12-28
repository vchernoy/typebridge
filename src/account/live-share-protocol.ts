/** Common validation for the untrusted owner and recipient wire payloads. */
import type { AccountDocumentContent } from './documents';
import type { Sealed } from './keys';

export interface LiveIdentity { id: string; generation: string; revision: number; commitId: string; epoch: number }
export const LIVE_ID = /^[a-f0-9]{32}$/;
export const LIVE_SEALED_MAX = 4 * 1024 * 1024;
export const LIVE_REVISION_MAX = 4096;
export const liveRecord = (v: unknown): Record<string, unknown> | undefined => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
export const isLiveId = (v: unknown): v is string => typeof v === 'string' && LIVE_ID.test(v);
export function parseLiveIdentity(value: unknown): LiveIdentity | undefined {
  const h = liveRecord(value);
  if (!h || !isLiveId(h.id) || !isLiveId(h.generation) || !isLiveId(h.commitId) || typeof h.revision !== 'number' || !Number.isSafeInteger(h.revision) ||
      h.revision < 1 || h.revision > LIVE_REVISION_MAX || typeof h.epoch !== 'number' || !Number.isSafeInteger(h.epoch) || h.epoch < 1 || h.epoch > h.revision) return undefined;
  return { id: h.id, generation: h.generation, revision: h.revision, commitId: h.commitId, epoch: h.epoch };
}
export function sameLiveIdentity(a: LiveIdentity, b: LiveIdentity): boolean {
  return a.id === b.id && a.generation === b.generation && a.revision === b.revision && a.commitId === b.commitId && a.epoch === b.epoch;
}
export function sameLiveCopy(a: Pick<LiveIdentity, 'id' | 'generation' | 'epoch'>, b: Pick<LiveIdentity, 'id' | 'generation' | 'epoch'>): boolean {
  return a.id === b.id && a.generation === b.generation && a.epoch === b.epoch;
}
export function parseLiveContent(value: unknown): AccountDocumentContent | undefined {
  const c = liveRecord(value);
  if (!c || Object.keys(c).length !== 3 || typeof c.title !== 'string' || typeof c.text !== 'string' || (c.format !== 'plain' && c.format !== 'markdown')) return undefined;
  return { title: c.title, text: c.text, format: c.format };
}
export function parseLiveEnvelope(value: unknown): Sealed | undefined {
  const c = liveRecord(value);
  if (!c || Object.keys(c).length !== 3 || c.v !== 1 || typeof c.iv !== 'string' || typeof c.ct !== 'string' ||
      !/^[A-Za-z0-9_-]{16}$/.test(c.iv) || c.ct.length < 22 || c.ct.length > LIVE_SEALED_MAX || !/^[A-Za-z0-9_-]+$/.test(c.ct) ||
      c.ct.length % 4 === 1 || (c.ct.length % 4 === 2 && !'AQgw'.includes(c.ct.at(-1)!)) ||
      (c.ct.length % 4 === 3 && !'AEIMQUYcgkosw048'.includes(c.ct.at(-1)!))) return undefined;
  const sealed = { v: 1 as const, iv: c.iv, ct: c.ct };
  return JSON.stringify(sealed).length <= LIVE_SEALED_MAX ? sealed : undefined;
}
export function liveBaseQuery(h: LiveIdentity): string {
  return new URLSearchParams({ generation: h.generation, revision: String(h.revision), commitId: h.commitId, epoch: String(h.epoch) }).toString();
}
