/**
 * Live Share owner controls: the listed working copies, the selected one with what is last known
 * about it, and the only copyable link. No DOM, no requests. The link is a secret: only `link()`
 * returns it, nothing here stores or shows it, and whatever makes it out of date drops it.
 */
import type { OwnedLiveCopy, OwnedLiveCopyPage } from '../account/live-share-discovery';
import { parseLiveIdentity, sameLiveIdentity, type LiveIdentity } from '../account/live-share-protocol';
import type { LiveMode } from '../view/live-document-session';

export type OwnerLink = { identity: LiveIdentity; href: string; role: LiveMode };

/** What may be shown: the link's permission, never the link. */
export type SelectedLiveCopy = {
  page: OwnedLiveCopyPage | undefined;
  /** The selected copy's last known head; undefined while a new separate copy is chosen. */
  identity: LiveIdentity | undefined;
  /** Permission of its active link as last known; null for none and for an unknown one. */
  role: LiveMode | null;
  /** The original was deleted, so this copy is kept for good but no longer shared. */
  archived: boolean;
  /** Permission of the link that can be copied here, if there is one. */
  linkRole: LiveMode | undefined;
};

export type LiveOwnerCopies = {
  selected: () => SelectedLiveCopy;
  link: () => OwnerLink | undefined;
  /** An answered head may be the selected copy's: the same copy, and not older than the known head. */
  follows: (head: LiveIdentity) => boolean;
  /** The listing says that this copy was already continued as another one. */
  continued: (id: string) => boolean;
  /** The owner's own reading of the selected copy. Drops the link when it is no longer the active one. */
  observe: (head: LiveIdentity, grant: { role: LiveMode | null; grantPresent: boolean; archived: boolean }) => void;
  /** The copy's head after a change that leaves its permission as it is known. */
  moveTo: (head: LiveIdentity) => void;
  /** A link was made: its copy becomes the selected one, and `row` is listed if it is new. */
  share: (link: OwnerLink, row: OwnedLiveCopy) => void;
  dropLink: () => void;
  /** Access changes, or may have changed: nothing is known about a link any more. */
  forgetGrant: () => void;
  /** A newly read listing. It selects its only copy, or none. */
  showPage: (page: OwnedLiveCopyPage) => void;
  /** Selects a listed copy, or a new separate one with ''. False, and no change, for a copy not listed. */
  select: (id: string) => boolean;
  /** Forgets the link and the selected copy for good. */
  clear: () => void;
};

/** The copy to start with: the given one, otherwise the only listed one. */
export function startingIdentity(given: LiveIdentity | undefined, page: OwnedLiveCopyPage | undefined): LiveIdentity | undefined {
  return (given && parseLiveIdentity(given)) ?? (page?.copies.length === 1 ? parseLiveIdentity(page.copies[0]) : undefined);
}

export function createLiveOwnerCopies(start: {
  page: OwnedLiveCopyPage | undefined;
  identity: LiveIdentity | undefined;
  /** The listing or the selected head changed, or a choice was refused: show the choices again. */
  onChoices: () => void;
}): LiveOwnerCopies {
  const { onChoices } = start;
  let { page, identity } = start;
  let link: OwnerLink | undefined;
  const listed = (id: string | undefined): OwnedLiveCopy | undefined => page?.copies.find(copy => copy.id === id);
  let archived = listed(identity?.id)?.originalDeleted === true;
  let role = listed(identity?.id)?.role ?? null;
  // A listing is a snapshot. Keep what was observed later while its rows are selected in turn,
  // including an unknown or closed grant after a change. These are not credentials; opening a
  // window still verifies the current head.
  const observed = new Map<string, { identity: LiveIdentity; role: LiveMode | null; archived: boolean }>();
  const noteObserved = (): void => {
    // Only a row of this bounded listing can be selected again. An attempted copy outside it
    // needs no entry (and cannot accumulate here).
    if (identity && listed(identity.id)) observed.set(identity.id, { identity: { ...identity }, role, archived });
  };
  const moveTo = (head: LiveIdentity): void => {
    identity = { ...head };
    noteObserved();
    onChoices();
  };

  return {
    selected: () => ({ page, identity, role, archived, linkRole: link?.role }),
    link: () => link,
    follows: head => !identity || (head.id === identity.id && head.generation === identity.generation &&
      head.revision >= identity.revision && head.epoch >= identity.epoch &&
      (head.revision !== identity.revision || sameLiveIdentity(head, identity))),
    continued: id => !!listed(id)?.continuedTo,
    observe: (head, grant) => {
      archived = grant.archived;
      role = grant.role;
      moveTo(head);
      if (link && (link.identity.generation !== head.generation || link.identity.epoch !== head.epoch ||
          grant.role !== link.role || !grant.grantPresent)) link = undefined;
    },
    moveTo,
    share: (made, row) => {
      if (page && !listed(row.id)) page = { ...page, copies: [...page.copies, row] };
      if (page && row.continuedFrom) {
        page = { ...page, copies: page.copies.map(copy => copy.id === row.continuedFrom ? { ...copy, continuedTo: row.id } : copy) };
      }
      archived = false;
      role = made.role;
      moveTo(made.identity);
      link = { ...made, identity: { ...made.identity } };
    },
    dropLink: () => { link = undefined; },
    forgetGrant: () => {
      link = undefined;
      role = null;
      noteObserved();
    },
    showPage: next => {
      // Another listing releases the only copyable link; reissue it if it is needed.
      link = undefined;
      page = next;
      // Newly fetched, not a return to the previous snapshot.
      observed.clear();
      const only = next.copies.length === 1 ? next.copies[0] : undefined;
      identity = only && parseLiveIdentity(only);
      archived = only?.originalDeleted === true;
      role = only?.role ?? null;
      onChoices();
    },
    select: id => {
      const row = listed(id);
      if (id && !row) { onChoices(); return false; }
      const next = row && parseLiveIdentity(row);
      if (identity?.id !== next?.id) link = undefined;
      // A confirmed change or reading can be newer than the listed head. Never bring back an
      // outdated permission, archived flag or revision limit by selecting the copy again.
      const known = next && observed.get(next.id);
      const current = known && known.identity.generation === next.generation ? known : undefined;
      identity = current ? { ...current.identity } : next;
      role = current ? current.role : row?.role ?? null;
      archived = current ? current.archived : row?.originalDeleted === true;
      onChoices();
      return true;
    },
    clear: () => {
      link = undefined;
      identity = undefined;
      observed.clear();
    },
  };
}
