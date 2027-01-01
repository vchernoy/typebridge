/**
 * Saving the host layout: positions, sizes and document ids, never document text. After the
 * stored content is erased it stops, and it does not save an erased document's id for a window
 * that still reports it (#257).
 */
import { onStorageClear } from '../editor/clear-data';
import { readHostLayout, writeHostLayout, type HostLayoutState } from './layout';
import { captureLayoutStorage } from './layout-storage';
import type { WindowArrangement } from './window-arrangement';

export type LayoutPersistenceDeps = {
  storage: Storage | undefined;
  arrangement: Pick<WindowArrangement, 'record' | 'forgetDocument'>;
  /** The document a window's editor reports now; undefined when it cannot be asked. */
  probeDocumentId: (windowId: string) => string | undefined;
};

export type LayoutPersistence = {
  /** The layout saved by the previous page, if any. */
  read: () => HostLayoutState | undefined;
  save: () => void;
  /** Save nothing from now on: the stored content was erased. */
  stop: () => void;
  stopped: () => boolean;
  /** A window says which document it shows; false while that is still the one just erased there. */
  acceptDocument: (windowId: string, documentId: string) => boolean;
};

export function createLayoutPersistence(deps: LayoutPersistenceDeps): LayoutPersistence {
  const { storage, arrangement } = deps;
  const layoutStorage = storage ? captureLayoutStorage(storage) : undefined;
  let storageCleared = false;
  /** Windows whose document was erased, with its id. */
  const clearedWindows = new Map<string, string>();
  onStorageClear(detail => {
    if (!detail.documentId) { storageCleared = true; return; }
    for (const id of arrangement.forgetDocument(detail.documentId)) clearedWindows.set(id, detail.documentId);
  });

  return {
    read: () => readHostLayout(layoutStorage),
    save: () => {
      if (storageCleared) return;
      writeHostLayout(arrangement.record(win => {
        // Prefer a live probe; if the iframe is already gone (host unload), keep the last known id.
        const probed = deps.probeDocumentId(win.id);
        return clearedWindows.has(win.id) ? undefined : probed ?? win.documentId;
      }), layoutStorage);
    },
    stop: () => { storageCleared = true; },
    stopped: () => storageCleared,
    acceptDocument: (windowId, documentId) => {
      if (clearedWindows.has(windowId)) {
        if (documentId === clearedWindows.get(windowId)) return false;
        clearedWindows.delete(windowId);
      }
      return true;
    },
  };
}
