/**
 * A window's editor iframe: loads it, and connects its same-origin content to the host, which
 * its pointer, focus and key events do not reach. Then waits for the editor's hooks to show its
 * title and give it the host Focus state.
 */
import { editorWindowApi } from '../view/embed-api';
import { isCycleKey } from './window-cycle';
import type { WindowShell } from './window-shell';

export type WindowFrameDeps = {
  frame: HTMLIFrameElement;
  titleField: Pick<WindowShell['titleField'], 'title' | 'syncTitleEditable' | 'applyChromeTitle'>;
  src: string;
  hostFocus: () => boolean;
  /** This window is the active one. */
  isActive: () => boolean;
  activate: () => void;
  /** F6 in the editor: move focus to the next (or previous) window. */
  cycleFocus: (backward: boolean) => void;
};

export function connectWindowFrame(deps: WindowFrameDeps): void {
  const { frame, hostFocus } = deps;
  const { title, syncTitleEditable, applyChromeTitle } = deps.titleField;

  // Iframe pointer/focus events do not bubble to the shell. Wire same-origin
  // content so clicking or focusing the editor still raises the window.
  const activateFromIframe = (): void => { deps.activate(); };
  const onFrameCycleKey = (event: KeyboardEvent): void => {
    if (!isCycleKey(event)) return;
    event.preventDefault();
    deps.cycleFocus(event.shiftKey);
  };

  // Hooks register at the end of the editor boot — retry briefly after load.
  // Keep refreshing title editability after hooks appear: draft init may still
  // hold the iframe title read-only for a few frames (ownership acquire).
  const waitForHooks = (): void => {
    let attempts = 0;
    const syncHooks = (): void => {
      const hooks = editorWindowApi(frame.contentWindow);
      if (hooks?.__typebridgeGetTitle) applyChromeTitle(hooks.__typebridgeGetTitle());
      syncTitleEditable();
      if (hostFocus()) hooks?.__typebridgeSetFocusMode?.(deps.isActive());
      const hooksReady = !!hooks?.__typebridgeGetTitle && (!hostFocus() || !!hooks.__typebridgeSetFocusMode);
      const titleReady = !title.readOnly;
      if ((hooksReady && titleReady) || attempts++ >= 80) return;
      window.setTimeout(syncHooks, 50);
    };
    syncHooks();
  };

  // load + readyState=complete can both call wireFrame for the same document —
  // bind activation/F6 once per Document so F6 does not skip a window.
  let wiredDoc: Document | null = null;
  const wireFrame = (): void => {
    try {
      const doc = frame.contentDocument;
      if (!doc) return;
      if (wiredDoc !== doc) {
        wiredDoc = doc;
        doc.addEventListener('pointerdown', activateFromIframe);
        doc.addEventListener('focusin', activateFromIframe);
        // F6 inside the iframe does not bubble to the host — listen here too.
        doc.addEventListener('keydown', onFrameCycleKey);
      }
      waitForHooks();
    } catch { /* Unexpected cross-origin — chrome-only activation remains. */ }
  };
  frame.addEventListener('load', wireFrame);
  frame.src = deps.src;
  // Cached navigations may complete before the listener is attached.
  try {
    if (frame.contentDocument?.readyState === 'complete') wireFrame();
  } catch { /* Ignore. */ }
}
