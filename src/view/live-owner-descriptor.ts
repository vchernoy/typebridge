/** A non-authorizing, memory-only descriptor. It names the exact reviewed
 * working copy and expected account key identifier, never any key or token. */
import { liveRecord, parseLiveIdentity, type LiveIdentity } from '../account/live-share-protocol';
import type { LiveMode } from './live-document-session';

export interface OwnerLaunchDescriptor {
  identity: LiveIdentity;
  originalId: string;
  keyId: string;
  mode: LiveMode;
}

export function parseOwnerLaunchDescriptor(value: unknown): OwnerLaunchDescriptor | undefined {
  const row = liveRecord(value), identity = parseLiveIdentity(row?.identity), raw = liveRecord(row?.identity);
  if (!row || Object.keys(row).length !== 4 || !raw || Object.keys(raw).length !== 5 || !identity ||
      typeof row.originalId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(row.originalId) || row.originalId === identity.id ||
      typeof row.keyId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(row.keyId) ||
      (row.mode !== 'view' && row.mode !== 'edit')) return undefined;
  return { identity, originalId: row.originalId, keyId: row.keyId, mode: row.mode };
}
