/**
 * Live Share owner controls: reads the selected working copy as it is now, before every action on
 * it. Keeps in live-owner-copies.ts what it learns, and throws when the answer isn't a later state
 * of the same copy of the same original.
 */
import { readOwnedLiveRevision, type OwnerAccount, type ReviewedLiveRevision } from '../account/live-share-document';
import type { ReviewedLiveGrant } from '../account/live-share-owner';
import { liveRecord, parseLiveIdentity, sameLiveIdentity, type LiveIdentity } from '../account/live-share-protocol';
import type { LiveMode } from '../view/live-document-session';
import type { LiveOwnerCopies } from './live-owner-copies';
import type { LiveOwnerLifetime } from './live-owner-lifetime';

/** `role` is the active link's permission; null without an active link. */
export type InspectedGrant = { reviewed: ReviewedLiveGrant; role: LiveMode | null };
export type InspectedRevision = { reviewed: ReviewedLiveRevision; role: LiveMode | null };

export type LiveOwnerInspection = {
  /**
   * Who has access, without the text. Enough to end or replace access, and guests who keep writing
   * can't hold it up by changing the exact revision.
   */
  grant: () => Promise<InspectedGrant>;
  /** The exact decrypted revision as well, for actions on the text. */
  revision: () => Promise<InspectedRevision>;
};

type OwnerHead = { identity: LiveIdentity; role: LiveMode | null; grantPresent: boolean; archived: boolean };

function parseOwnerHead(answer: unknown, originalId: string): OwnerHead | undefined {
  const raw = liveRecord(answer), identity = parseLiveIdentity(raw);
  if (!raw || !identity || raw.originalId !== originalId || typeof raw.grantPresent !== 'boolean') return undefined;
  if (raw.role !== null && raw.role !== 'view' && raw.role !== 'edit') return undefined;
  if (!raw.grantPresent && raw.role !== null) return undefined;
  const archived = raw.originalDeleted === true;
  if ((Object.hasOwn(raw, 'originalDeleted') && !archived) || (archived && raw.grantPresent)) return undefined;
  return { identity, role: raw.role, grantPresent: raw.grantPresent, archived };
}

export function createLiveOwnerInspection(deps: {
  account: OwnerAccount;
  originalId: string;
  keyId: string;
  lifetime: Pick<LiveOwnerLifetime, 'active' | 'ensure' | 'signal'>;
  copies: Pick<LiveOwnerCopies, 'selected' | 'follows' | 'observe'>;
}): LiveOwnerInspection {
  const { account, originalId, keyId, lifetime, copies } = deps;

  const grant = async (): Promise<InspectedGrant> => {
    lifetime.ensure();
    const selected = copies.selected().identity;
    if (!selected) throw new Error('Missing shared identity');
    const answer = await account.client.liveOwnerHead(selected.id, lifetime.signal, lifetime.active);
    lifetime.ensure();
    const head = parseOwnerHead(answer, originalId);
    if (!head || !copies.follows(head.identity)) throw new Error('Invalid shared head');
    const { identity, role, grantPresent, archived } = head;
    copies.observe(identity, { role, grantPresent, archived });
    return { reviewed: { identity, originalId, keyId, grantPresent, ...(archived ? { originalDeleted: true as const } : {}) }, role };
  };

  const revision = async (): Promise<InspectedRevision> => {
    const inspected = await grant();
    const reviewed = await readOwnedLiveRevision(account, inspected.reviewed.identity);
    lifetime.ensure();
    if (reviewed.originalId !== originalId || reviewed.grantPresent !== inspected.reviewed.grantPresent ||
        reviewed.originalDeleted !== inspected.reviewed.originalDeleted ||
        !sameLiveIdentity(reviewed.identity, inspected.reviewed.identity)) throw new Error('Changed shared head');
    return { reviewed, role: inspected.role };
  };

  return { grant, revision };
}
