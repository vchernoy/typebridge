/** Real owner controls stay on the page that owns Settings/Account.
 * An editor iframe supplies only its explicit selection, focus anchor and
 * recovery callback. Master keys, tokens and account instances stay here. */
import type { Account } from '../account/account';
import { ACCOUNT_API } from '../account/client';
import type { AccountDocumentContent } from '../account/documents';
import { trustedLiveApi } from '../account/live-api-origin';
import { exposeHostPageApi } from '../view/embed-api';
import { reserveOwnerWindow } from '../view/live-owner-window';
import { createLiveOwnerPickerAction } from './live-owner-controls';
import '../styles/live-owner-panel.css';

export function installLiveOwnerPicker(account: Account): void {
  if (import.meta.env.VITE_LIVE_SHARE !== '1' || window.top !== window ||
      !['/', '/index.html', '/editor.html'].includes(location.pathname) || document.documentElement.dataset.liveBoot) return;
  try { trustedLiveApi(location.origin, ACCOUNT_API); } catch { return; }
  let stopped = false, previous: (() => void) | undefined;
  const enabled = () => !stopped && !document.documentElement.dataset.liveBoot && !!account.unlocked;
  window.addEventListener('pagehide', () => { stopped = true; previous?.(); }, { once: true });
  exposeHostPageApi({ __typebridgeLiveShare: () => ({
    enabled,
    async manage(selection, returnFocus, recover: (content: AccountDocumentContent, signal: AbortSignal) => Promise<boolean>) {
      if (!enabled()) return false;
      const sourceDoc = returnFocus.ownerDocument, source = sourceDoc.defaultView;
      if (!source) return false;
      const sourceLive = () => {
        try {
          return enabled() && returnFocus.isConnected && source.document === sourceDoc &&
            source.location.origin === location.origin && !sourceDoc.documentElement.dataset.liveBoot &&
            (source === window || source.parent === window && !!source.frameElement?.isConnected);
        } catch { return false; }
      };
      if (!sourceLive()) return false;
      previous?.();
      const life = new AbortController(), container = document.createElement('aside');
      container.id = 'live-owner-controls'; container.className = 'live-owner-panel'; container.hidden = true;
      document.body.append(container);
      let action: ReturnType<typeof createLiveOwnerPickerAction> | undefined;
      let closed = false, presented = false;
      const active = () => !closed && sourceLive() && !life.signal.aborted;
      const observer = new MutationObserver(() => {
        container.hidden = !container.firstElementChild;
        if (presented && container.hidden) close();
      });
      const frameObserver = new MutationObserver(() => { if (!sourceLive()) close(); });
      const close = () => {
        if (closed) return;
        closed = true; life.abort(); observer.disconnect(); frameObserver.disconnect();
        source.removeEventListener('pagehide', close); action?.detach(); container.remove();
        if (previous === close) previous = undefined;
      };
      previous = close;
      source.addEventListener('pagehide', close, { once: true });
      observer.observe(container, { childList: true });
      if (source !== window) frameObserver.observe(document.body, { childList: true, subtree: true });
      try {
        action = createLiveOwnerPickerAction({ document, container, account, origin: location.origin,
          enabled: active, signal: life.signal,
          recover: (content, signal) => active() && !signal.aborted ? recover(content, signal) : Promise.resolve(false),
          prepareOwnerWindow: options => reserveOwnerWindow(window, options),
        });
        if (!await action.manage(selection, returnFocus) || !active()) { close(); return false; }
        presented = true; container.hidden = false;
        container.querySelector<HTMLElement>('select')?.focus();
        return true;
      } catch { close(); return false; }
    },
  }) });
}
