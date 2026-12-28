/** Disabled owner discovery: no plaintext, keys or token are returned or
 * persisted. Each explicit original selection performs an authenticated read. */
import { unlockStamp } from './unlock-identity';
import { AccountLockedError } from './account';
import type { AccountDispatchGuard } from './client';
import { LiveSaveBackError, type OwnerAccount } from './live-share-document';
import { isLiveId, liveRecord, parseLiveIdentity, type LiveIdentity } from './live-share-protocol';

export const LIVE_DISCOVERY_MAX = 16;
export interface OwnedLiveCopy extends LiveIdentity {
  originalId: string;
  role: 'view' | 'edit' | null;
  expiresAt: number | null;
  updatedAt: number;
  grantPresent: boolean;
  continuedFrom: string | null;
  continuedTo: string | null;
  /** Permanently archived after deletion of the original. */
  originalDeleted?: true;
}
export interface OwnedLiveCopyPage { copies: OwnedLiveCopy[]; next: string | null }
const validDate = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;

export async function listOwnedLiveCopies(account: OwnerAccount, originalId: string, after?: string, signal?: AbortSignal, guard?: AccountDispatchGuard): Promise<OwnedLiveCopyPage> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(originalId) || (after !== undefined && !/^[a-f0-9]{32}$/.test(after))) throw new LiveSaveBackError('invalid_source');
  const unlocked = unlockStamp(account.use());
  if (!unlocked) throw new AccountLockedError();
  const active = () => unlockStamp(account.unlocked) === unlocked && !signal?.aborted && (guard?.() ?? true);
  if (!active()) throw new AccountLockedError();
  const reply = liveRecord(await account.client.liveOwnerCopies(originalId, after, signal, active));
  if (!active()) throw new AccountLockedError();
  if (!reply || Object.keys(reply).length !== 3 || reply.originalId !== originalId || !Array.isArray(reply.copies) || reply.copies.length > LIVE_DISCOVERY_MAX) throw new LiveSaveBackError('invalid_source');
  let previous = after ?? '';
  const copies: OwnedLiveCopy[] = reply.copies.map(value => {
    const row = liveRecord(value), identity = parseLiveIdentity(row);
    if (!row || Object.keys(row).length !== (row.originalDeleted === true ? 13 : 12) || (Object.hasOwn(row, 'originalDeleted') && row.originalDeleted !== true) || !identity || identity.id <= previous || row.originalId !== originalId ||
        (row.role !== null && row.role !== 'view' && row.role !== 'edit') ||
        (row.expiresAt !== null && !validDate(row.expiresAt)) || !validDate(row.updatedAt) ||
        typeof row.grantPresent !== 'boolean' || (row.grantPresent !== (row.expiresAt !== null)) ||
        (!row.grantPresent && row.role !== null) || (row.originalDeleted === true && row.grantPresent) || (row.continuedFrom !== null && (!isLiveId(row.continuedFrom) || row.continuedFrom === identity.id)) ||
        (row.continuedTo !== null && (!isLiveId(row.continuedTo) || row.continuedTo === identity.id))) throw new LiveSaveBackError('invalid_source');
    previous = identity.id;
    return { ...identity, originalId, role: row.role, expiresAt: row.expiresAt, updatedAt: row.updatedAt, grantPresent: row.grantPresent, continuedFrom: row.continuedFrom, continuedTo: row.continuedTo, ...(row.originalDeleted === true ? { originalDeleted: true as const } : {}) };
  });
  if (reply.next !== null && (copies.length !== LIVE_DISCOVERY_MAX || reply.next !== copies.at(-1)?.id)) throw new LiveSaveBackError('invalid_source');
  return { copies, next: reply.next as string | null };
}
