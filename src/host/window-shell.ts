/**
 * One host window's elements: the shell (a named region) with its title bar, resize handles and
 * editor iframe, and how they show the window's place, layout mode and title. What the controls
 * do is wired by the caller (window-frame.ts, window-drag.ts, window-keyboard.ts).
 */
import type { HostWindowLayout } from './layout';
import type { EffectiveLayoutMode } from './layout-mode';
import { createWindowTitle, displayTitle, moveHandleLabel } from './window-title';

export type WindowShellDeps = {
  mode: () => EffectiveLayoutMode;
  /** Make this window the active one. */
  activate: () => void;
  /** F6 in the title: move focus to the next (or previous) window from this one. */
  cycleFocus: (backward: boolean) => void;
};

export type WindowShell = {
  element: HTMLElement;
  titleBar: HTMLElement;
  moveHandle: HTMLElement;
  closeBtn: HTMLButtonElement;
  /** The eight edges and corners; `data-resize` names each one. */
  resizeHandles: HTMLElement[];
  frame: HTMLIFrameElement;
  /** The title field and its rename actions (window-title.ts). */
  titleField: ReturnType<typeof createWindowTitle>;
  /** Put the shell where the layout says. */
  place: (win: HostWindowLayout) => void;
  markActive: (active: boolean) => void;
  /** Host Focus shows only the active window; the move handle's name follows the mode. */
  showMode: (state: { hostFocus: boolean; active: boolean }) => void;
  /** Show a title the editor reported; text being typed in the title field stays. */
  showReportedTitle: (raw: string) => void;
};

const RESIZE_HANDLES: Array<[string, string]> = [
  ['n', 'top'],
  ['s', 'bottom'],
  ['e', 'right'],
  ['w', 'left'],
  ['ne', 'top-right'],
  ['nw', 'top-left'],
  ['se', 'bottom-right'],
  ['sw', 'bottom-left'],
];

function createResizeHandles(): HTMLElement[] {
  return RESIZE_HANDLES.map(([edge, label]) => {
    const handle = document.createElement('div');
    handle.className = `host-window-resize host-window-resize-${edge}`;
    handle.dataset.resize = edge;
    handle.setAttribute('aria-hidden', 'true');
    handle.title = `Resize ${label}`;
    return handle;
  });
}

function createMoveHandle(windowId: string): HTMLElement {
  const moveHandle = document.createElement('div');
  moveHandle.className = 'host-window-move';
  moveHandle.tabIndex = 0;
  moveHandle.setAttribute('role', 'button');
  moveHandle.setAttribute(
    'aria-label',
    `Move window ${windowId} (arrow keys; Ctrl/⌘+Shift+arrows to resize)`,
  );
  return moveHandle;
}

function createCloseButton(windowId: string): HTMLButtonElement {
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'host-window-close';
  closeBtn.dataset.hostAction = 'close-window';
  closeBtn.setAttribute('aria-label', `Close window ${windowId}`);
  closeBtn.textContent = '×';
  return closeBtn;
}

function createEditorFrame(windowId: string): HTMLIFrameElement {
  const frame = document.createElement('iframe');
  frame.className = 'host-editor';
  frame.dataset.windowId = windowId;
  frame.title = 'TypeBridge editor';
  frame.allow = 'clipboard-read; clipboard-write';
  return frame;
}

/** Build the window's elements. The caller adds `element` to the page and loads the frame. */
export function createWindowShell(windowId: string, deps: WindowShellDeps): WindowShell {
  const shell = document.createElement('section');
  shell.className = 'host-window';
  shell.dataset.windowId = windowId;
  // #175 step 11: named region for AT — aria-label tracks the document title.
  shell.setAttribute('role', 'region');
  shell.setAttribute('aria-label', `Editor window ${windowId}`);

  const titleBar = document.createElement('header');
  titleBar.className = 'host-window-titlebar';
  const moveHandle = createMoveHandle(windowId);
  const closeBtn = createCloseButton(windowId);
  const frame = createEditorFrame(windowId);
  const titleField = createWindowTitle({ windowId, shell, frame, moveHandle, closeBtn, ...deps });
  const { title, renameBtn } = titleField;
  titleBar.append(moveHandle, title, renameBtn, closeBtn);

  const resizeHandles = createResizeHandles();
  shell.append(...resizeHandles, titleBar, frame);

  return {
    element: shell,
    titleBar,
    moveHandle,
    closeBtn,
    resizeHandles,
    frame,
    titleField,
    place: win => {
      shell.style.left = `${win.x}px`;
      shell.style.top = `${win.y}px`;
      shell.style.width = `${win.w}px`;
      shell.style.height = `${win.h}px`;
      shell.style.zIndex = String(win.z);
    },
    markActive: active => {
      shell.classList.toggle('is-active', active);
      // Regions do not support aria-selected; mark the active shell with aria-current.
      if (active) shell.setAttribute('aria-current', 'true');
      else shell.removeAttribute('aria-current');
    },
    showMode: ({ hostFocus, active }) => {
      shell.classList.toggle('is-host-focused', hostFocus && active);
      shell.hidden = hostFocus && !active;
      // Keep the title handle focusable in stacked mode for keyboard height resize.
      moveHandle.tabIndex = hostFocus ? -1 : 0;
      const label = title.value.trim() || title.title || 'Untitled document';
      moveHandle.setAttribute('aria-label', moveHandleLabel(windowId, label, deps.mode()));
    },
    showReportedTitle: raw => {
      const label = displayTitle(raw);
      if (document.activeElement !== title) {
        title.value = label;
      }
      title.title = label;
      shell.setAttribute('aria-label', label);
      frame.title = label;
      moveHandle.setAttribute('aria-label', moveHandleLabel(windowId, label, deps.mode()));
      closeBtn.setAttribute('aria-label', `Close ${label}`);
    },
  };
}
