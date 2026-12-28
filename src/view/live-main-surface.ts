/** Actual main.ts's live-specific binding of the ordinary editor surface,
 * presentation/read-only policy and exact authenticated title. Keep these
 * together so Rendered mode cannot fight the session's workspace role. */
import type { Editor } from '../editor/editor';
import type { StoredDraft } from '../editor/indexeddb';
import { UNTITLED_TITLE } from '../editor/drafts';
import { createLiveEditorSurface } from './live-document-session';
import type { Workspace } from './workspace';
import type { AccountDocumentContent } from '../account/documents';

export function editorHostTitle(raw: string, live: boolean): string {
  return live ? raw : raw.trim() || UNTITLED_TITLE;
}

/** Native input elements normalize newlines. Refuse to mount/adopt a snapshot
 * that they cannot represent byte-for-byte rather than silently rewriting it.
 * This is a UI restriction only; owner/history transport still supports exact
 * stored payload recovery. Empty and whitespace-only titles are representable. */
export function liveEditorCanRepresent(content: AccountDocumentContent): boolean {
  return !/[\r\n]/.test(content.title) && !content.text.includes('\r');
}

export function createMainLiveSurface(deps: {
  editor: Editor;
  titleEditor: Editor;
  snapshot: () => StoredDraft;
  setFormat: (format: AccountDocumentContent['format']) => void;
  withoutEditTracking: (apply: () => void) => void;
  afterBaseline: () => void;
  workspace: Workspace;
  saveSoon: () => void;
  rendered: () => boolean;
  viewMode: boolean;
  persistenceAccess: () => boolean;
  applyRemoteReadOnly: (blocked: boolean) => void;
}) {
  const surface = createLiveEditorSurface({ ...deps,
    snapshot: () => ({ ...deps.snapshot(), title: editorHostTitle(deps.titleEditor.field.value, true) }),
    afterBaseline: () => {
      deps.afterBaseline();
      // Presentation must not suppress the ordinary mirror's local save.
      if (!deps.viewMode && deps.persistenceAccess()) {
        deps.workspace.setDirty(true); deps.workspace.bumpContentRevision(); deps.saveSoon();
      }
    },
  });
  return {
    // The session and ordinary editor must agree about the workspace role.
    // Persistence still has its independent ordinary ownership gate.
    mayEditLocal: () => !deps.viewMode && !deps.rendered() && deps.persistenceAccess(),
    surface: {
      ...surface,
      setReadOnly(blocked: boolean) {
        surface.setReadOnly(blocked || deps.rendered() || deps.viewMode);
        deps.applyRemoteReadOnly(blocked);
      },
      applyBaseline(next: AccountDocumentContent, recovered: boolean) {
        if (!liveEditorCanRepresent(next)) throw new Error('Live snapshot cannot be represented by this editor');
        surface.applyBaseline(next, recovered);
      },
    },
  };
}
