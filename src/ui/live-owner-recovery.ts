/**
 * Live Share owner controls: keeps a shared text as a separate local document, the latest revision
 * of a closed copy or a version of its history. Only the text that the owner reviewed is kept, read
 * again right before; the shared copy and the original stay as they are.
 */
import {
  listOwnedLiveHistory, readOwnedLiveHistoryVersion, readOwnedLiveRevision, type OwnerAccount, type ReviewedLiveRevision,
} from '../account/live-share-document';
import { LIVE_REVISION_MAX } from '../account/live-share-protocol';
import { recoveryVersionContent } from '../editor/version-policy';
import type { StoredVersion, VersionInfo } from '../editor/versions';
import type { showOwnedLiveHistoryComparison } from './history-dialog';
import type { AskOwner, LiveOwnerAction } from './live-owner-action-gate';
import type { LiveOwnerInspection } from './live-owner-inspection';
import type { LiveOwnerLifetime } from './live-owner-lifetime';

export type RecoveryContent = ReturnType<typeof recoveryVersionContent>;

export type LiveOwnerRecoveryDeps = {
  account: OwnerAccount;
  originalId: string;
  lifetime: Pick<LiveOwnerLifetime, 'active' | 'ensure' | 'signal'>;
  inspection: Pick<LiveOwnerInspection, 'revision'>;
  ask: AskOwner;
  /** The history dialog; resolves with the version to keep, if any. */
  showHistory: typeof showOwnedLiveHistoryComparison;
  /** Opens the text as a new local document; false when that can't be confirmed. */
  recover: (content: RecoveryContent, signal: AbortSignal) => Promise<boolean>;
  tell: (text: string) => void;
};

type Text = Pick<StoredVersion, 'title' | 'text' | 'format'>;
const sameText = (a: Text, b: Text): boolean => a.title === b.title && a.text === b.text && a.format === b.format;

export function createLiveOwnerRecovery(deps: LiveOwnerRecoveryDeps): { keepLatest: LiveOwnerAction; history: LiveOwnerAction } {
  const { account, lifetime, inspection, tell } = deps;

  const keepLatest: LiveOwnerAction = async opener => {
    const { reviewed } = await inspection.revision();
    if (!reviewed.originalDeleted && reviewed.identity.revision !== LIVE_REVISION_MAX) { tell('The copy has not reached its revision limit.'); return; }
    if (!await deps.ask(opener, 'Keep latest accepted revision?', 'Save the latest accepted shared text as a separate ordinary local document. This does not include unsent edits in other windows, change shared history or write the private original.', 'Keep local copy')) return;
    const exact = await readOwnedLiveRevision(account, reviewed.identity);
    lifetime.ensure();
    if (exact.originalId !== deps.originalId || !sameText(exact.content, reviewed.content)) throw new Error('Changed reviewed source');
    tell(await deps.recover(exact.content, lifetime.signal)
      ? 'Latest accepted revision saved as a separate local copy.'
      : 'Could not confirm the local recovery copy. The old shared copy is unchanged.');
  };

  /** Shows the revisions before the reviewed one. Resolves with the chosen version and what the server lists about it. */
  const chooseVersion = async ({ identity, content }: ReviewedLiveRevision, opener: HTMLElement) => {
    const versions = (await listOwnedLiveHistory(account, identity.id))
      .filter(info => info.generation === identity.generation && info.revision < identity.revision);
    lifetime.ensure();
    const infoByRevision = new Map(versions.map(info => [info.revision, info]));
    const listed: VersionInfo[] = versions.map(info => (
      { documentId: info.id, revision: info.revision, savedAt: info.savedAt, keptAt: info.keptAt, size: info.sealedBytes }));
    const read = async (revision: number): Promise<StoredVersion | undefined> => {
      if (!lifetime.active()) return undefined;
      const info = infoByRevision.get(revision);
      if (!info) return undefined;
      const version = await readOwnedLiveHistoryVersion(account, info);
      lifetime.ensure();
      return version;
    };
    const chosen = await deps.showHistory({ id: identity.id, ...content, private: false }, listed, read, opener, lifetime.signal);
    return chosen && { chosen, info: infoByRevision.get(chosen.revision) };
  };

  const history: LiveOwnerAction = async opener => {
    const { reviewed } = await inspection.revision();
    const choice = await chooseVersion(reviewed, opener);
    if (!choice || !lifetime.active()) return;
    // Only the chosen version as the server has it can be kept.
    const { chosen, info } = choice;
    if (!info || chosen.documentId !== info.id) throw new Error('History selection changed');
    const verified = await readOwnedLiveHistoryVersion(account, info);
    lifetime.ensure();
    if (!sameText(verified, chosen) || verified.savedAt !== chosen.savedAt) {
      tell('Selected history changed while it was being reviewed. No recovery copy was created.');
      return;
    }
    tell(await deps.recover(recoveryVersionContent(verified), lifetime.signal)
      ? 'Version saved as a separate recovery document.'
      : 'Could not confirm the recovery copy. Shared copy and original are unchanged.');
  };

  return { keepLatest, history };
}
