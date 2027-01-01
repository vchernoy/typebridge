/**
 * The last text, title and history (+ content revision) taken while `mayWrite` / !privateNow.
 * Cross-tab `storage` can arrive after localStorage already flipped; live snapshot() then
 * can include post-private typing. The session last-save prefers this boundary (#260 P1).
 */
import type { StoredDraft } from '../editor/indexeddb';
import { privateNow } from '../editor/privacy';
import type { EditorState } from './editor-state';
import type { Workspace } from './workspace';

export type WritableSnapshotDeps = {
  workspace: Pick<Workspace, 'contentRevision'>;
  snapshot: () => StoredDraft;
};

export type WritableSnapshot = {
  /**
   * Record the current editor surface while writes are still allowed. Call from input /
   * title / history paths **after** `scheduleSave()` bumps `contentRevision` (and after
   * showing a writable document) so a delayed cross-tab Private session notification can
   * last-save this boundary instead of post-private text, and so the freeze matches the
   * post-edit revision (#260 / #262).
   */
  note: () => void;
  forget: () => void;
  /** The boundary, or the live surface when none was recorded. It is used once. */
  take: () => { frozen: StoredDraft; frozenContentRevision: number };
};

export function createWritableSnapshot(state: EditorState, deps: WritableSnapshotDeps): WritableSnapshot {
  let lastWritable: { draft: StoredDraft; contentRevision: number } | undefined;

  return {
    note: () => {
      if (privateNow(state.active)) return;
      lastWritable = {
        draft: deps.snapshot(),
        contentRevision: deps.workspace.contentRevision(),
      };
    },
    forget: () => { lastWritable = undefined; },
    take: () => {
      const boundary = lastWritable;
      const frozen = boundary?.draft ?? deps.snapshot();
      const frozenContentRevision = boundary?.contentRevision ?? deps.workspace.contentRevision();
      lastWritable = undefined;
      return { frozen, frozenContentRevision };
    },
  };
}
