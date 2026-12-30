/**
 * Runs on the OLD address (typebridge.vchernoy.xyz), loaded by the redirect page of
 * vchernoy/typebridge-redirect as one classic script (#426). It reads this address's documents,
 * received links and settings with the app's own storage code, offers them as a backup file to
 * restore on typebridge.net/migrate.html (nothing is uploaded), and forwards.
 */
import { collectMoveData } from './collect';
import { MOVE_FORMAT, MOVE_VERSION, NEW_SITE, type MoveData } from './move-format';

export { collectMoveData };

type PageConfig = { site?: string; target?: string; go?: () => void; started?: boolean };
const config: PageConfig = (window as unknown as { TYPEBRIDGE_MIGRATION?: PageConfig }).TYPEBRIDGE_MIGRATION ?? {};
const site = config.site ?? NEW_SITE;
const forward = config.go ?? (() => location.replace(site + location.pathname + location.search + location.hash));


function plural(n: number, one: string, many: string): string { return `${n} ${n === 1 ? one : many}`; }

function downloadBackup(data: MoveData): void {
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `typebridge-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

function button(label: string, primary = false): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.style.cssText = `font:inherit;padding:10px 16px;margin:4px 8px 4px 0;border-radius:8px;cursor:pointer;${primary ? 'background:#3153e9;color:#fff;border:1px solid #3153e9' : 'background:transparent;color:inherit;border:1px solid currentColor'}`;
  return element;
}

async function start(): Promise<void> {
  let collected: Awaited<ReturnType<typeof collectMoveData>>;
  try { collected = await collectMoveData(); } catch { collected = { data: { format: MOVE_FORMAT, version: MOVE_VERSION, documents: [], shared: [], settings: {} }, unreadable: true }; }
  const { data, unreadable } = collected;
  if (!unreadable && !data.documents.length && !data.shared.length) {
    // Nothing worth a question; settings alone are not, and the new site has its own defaults.
    forward();
    return;
  }
  config.started = true;
  const main = document.getElementById('typebridge-migration') ?? document.body.appendChild(document.createElement('main'));
  main.replaceChildren();
  const heading = document.createElement('h1');
  heading.textContent = 'TypeBridge has moved to typebridge.net';
  const what = [data.documents.length ? plural(data.documents.length, 'document', 'documents') : '', data.shared.length ? plural(data.shared.length, 'received link', 'received links') : ''].filter(Boolean).join(' and ');
  const intro = document.createElement('p');
  const unreadNote = document.createElement('p');
  if (unreadable) {
    // Never forward past data that may still be here: explain, and let the person retry.
    unreadNote.textContent = 'Some of what this browser saved on the old address could not be read just now. Close any other TypeBridge tabs on the old address, then try again.' + (what ? ` Meanwhile you can back up what could be read (${what}).` : '');
  }
  if (what) {
    const restore = document.createElement('a');
    restore.href = site + '/migrate.html';
    restore.textContent = 'typebridge.net/migrate.html';
    intro.append(`This browser has ${what} saved on the old address. Browsers keep them separately for each address, so typebridge.net cannot see them. To bring them over, download a backup and restore the file on `, restore, '. Nothing is uploaded, and nothing is removed here.');
  }
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const backupButton = button('Download a backup', true);
  const skipButton = button('Continue to typebridge.net');
  const retryButton = button('Try again', !what);
  retryButton.addEventListener('click', () => location.reload());
  backupButton.addEventListener('click', () => { downloadBackup(data); status.textContent = 'Backup downloaded. Restore the file on typebridge.net/migrate.html.'; });
  skipButton.addEventListener('click', forward);
  if (unreadable && !what) main.append(heading, unreadNote, retryButton, skipButton, status);
  else main.append(heading, ...(unreadable ? [unreadNote] : []), intro, backupButton, ...(unreadable ? [retryButton] : []), skipButton, status);
  (unreadable && !what ? retryButton : backupButton).focus();
}

void start();
