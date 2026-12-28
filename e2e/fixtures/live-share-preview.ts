/** Imported only by scripts/serve-live-share-local.mjs's in-memory Vite
 * injection. Never imported by a shipped entry or production CI. */
import { pageAccountOrNull } from '../../src/account/account';
import type { AccountDocumentContent } from '../../src/account/documents';
import { createLiveOwnerPickerAction } from '../../src/ui/live-owner-controls';
import { createExistingRecipientLauncher } from '../../src/view/live-recipient-launch';
import { receiveAndLaunchExistingOwnerWindow } from '../../src/view/live-owner-launch';
import { reserveOwnerWindow } from '../../src/view/live-owner-window';
import { isScrubbedLive } from '../../src/live-route-scrub';

const local = () => window.top === window && location.protocol === 'http:' && location.hostname === '127.0.0.1' &&
  location.pathname === '/editor.html';
const lifetime = () => {
  const life = new AbortController();
  window.addEventListener('pagehide', () => life.abort(), { once: true });
  return life;
};

/** Early inline fixture retains captured parts in a closure only. */
export function launchPreviewRecipient(captured: Pick<Location, 'pathname' | 'search' | 'hash'>): void {
  if (!local() || !isScrubbedLive(window.location) || document.documentElement.dataset.liveBoot !== 'disabled') return;
  const life = lifetime();
  void createExistingRecipientLauncher({ enabled: local, signal: life.signal })(captured);
}

/** The child receives only a selection, then signs in/unlocks independently. */
export async function launchPreviewOwnerWindow(): Promise<void> {
  if (!local() || !isScrubbedLive(window.location) || document.documentElement.dataset.liveBoot !== 'missing' || !window.opener) return;
  const life = lifetime();
  await receiveAndLaunchExistingOwnerWindow({ enabled: local, signal: life.signal });
}

/** Injected into the existing ordinary editor account picker. Recovery is
 * the real main.ts createDocumentFrom callback supplied by the fixture. */
export function previewOwnerPicker(recover: (content: AccountDocumentContent, signal: AbortSignal) => Promise<boolean>) {
  if (!local() || new URLSearchParams(location.search).has('live') || document.documentElement.dataset.liveBoot) return undefined;
  const account = pageAccountOrNull();
  if (!account) return undefined;
  const life = lifetime();
  const container = document.createElement('aside');
  container.id = 'local-preview-owner-controls';
  container.style.cssText = 'position:fixed;inset:5rem 1rem auto auto;z-index:100;max-width:min(44rem,90vw);max-height:72vh;overflow:auto;background:Canvas;color:CanvasText;border:1px solid;padding:12px;border-radius:8px;';
  container.hidden = true;
  const observer = new MutationObserver(() => { container.hidden = !container.firstElementChild; });
  observer.observe(container, { childList: true });
  document.body.append(container);
  life.signal.addEventListener('abort', () => { observer.disconnect(); container.remove(); }, { once: true });
  return createLiveOwnerPickerAction({ document, container, account, origin: location.origin, enabled: local, signal: life.signal, recover,
    prepareOwnerWindow: options => reserveOwnerWindow(window, options) });
}
