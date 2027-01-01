/**
 * The message an editor window posts to the host when it shows a document or its title changes:
 * keeps that window's document id in the layout and its title on the title bar.
 */
import type { LayoutPersistence } from './layout-persistence';
import type { WindowArrangement } from './window-arrangement';
import type { WindowShells } from './window-shells';

export type ActiveDraftMessage = { windowId: string; documentId: string; title?: string };

/** The message in a `message` event's data, or undefined when it is something else. */
export function parseActiveDraftMessage(value: unknown): ActiveDraftMessage | undefined {
  const data = value as {
    type?: string;
    windowId?: string;
    documentId?: string;
    title?: string;
  } | null;
  if (!data || data.type !== 'typebridge-active-draft') return undefined;
  if (typeof data.windowId !== 'string' || typeof data.documentId !== 'string') return undefined;
  return {
    windowId: data.windowId,
    documentId: data.documentId,
    ...(typeof data.title === 'string' ? { title: data.title } : {}),
  };
}

export type ActiveDraftListenerDeps = {
  arrangement: Pick<WindowArrangement, 'has' | 'setDocument'>;
  shells: Pick<WindowShells, 'get'>;
  persistence: Pick<LayoutPersistence, 'acceptDocument' | 'save'>;
};

/** Listen for the message. Returns a function that stops listening. */
export function listenForActiveDraft(deps: ActiveDraftListenerDeps): () => void {
  const { arrangement, shells, persistence } = deps;
  const onMessage = (event: MessageEvent): void => {
    if (event.origin !== window.location.origin) return;
    const message = parseActiveDraftMessage(event.data);
    if (!message) return;
    const { windowId, documentId, title } = message;
    if (!arrangement.has(windowId)) return;
    if (!persistence.acceptDocument(windowId, documentId)) return;
    arrangement.setDocument(windowId, documentId);
    if (title !== undefined) shells.get(windowId)?.showReportedTitle(title);
    // Focus-aware: the saved layout keeps the pre-Focus geometry and focusWindowId.
    persistence.save();
  };
  window.addEventListener('message', onMessage);
  return () => { window.removeEventListener('message', onMessage); };
}
