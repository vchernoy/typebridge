/** Opt-in real application launcher; no synthetic fixture or account adapter.
 * Owner children authenticate independently; recipients need only capability. */
import { ACCOUNT_API } from '../account/client';
import { trustedLiveApi } from '../account/live-api-origin';
import { isScrubbedLive } from '../live-route-scrub';
import { createExistingRecipientLauncher } from './live-recipient-launch';
import { receiveAndLaunchExistingOwnerWindow } from './live-owner-launch';

const enabled = () => {
  if (import.meta.env.VITE_LIVE_SHARE !== '1' || !ACCOUNT_API || window.top !== window ||
    location.pathname !== '/editor.html' || !isScrubbedLive(window.location)) return false;
  try { trustedLiveApi(location.origin, ACCOUNT_API); return true; } catch { return false; }
};
const lifetime = () => {
  const life = new AbortController();
  window.addEventListener('pagehide', () => life.abort(), { once: true });
  return life;
};

let recipientUsed = false;
export function launchLiveRecipient(captured: Pick<Location, 'pathname' | 'search' | 'hash'>): void {
  if (recipientUsed) return;
  recipientUsed = true;
  if (!enabled() || document.documentElement.dataset.liveBoot !== 'disabled') return;
  const life = lifetime();
  void createExistingRecipientLauncher({ enabled, signal: life.signal, apiBase: ACCOUNT_API })(captured);
}

let ownerUsed = false;
export async function launchLiveOwnerWindow(): Promise<void> {
  if (ownerUsed) return;
  ownerUsed = true;
  if (!enabled() || document.documentElement.dataset.liveBoot !== 'missing' || !window.opener) return;
  const life = lifetime();
  await receiveAndLaunchExistingOwnerWindow({ enabled, signal: life.signal });
}
