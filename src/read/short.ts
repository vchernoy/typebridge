/**
 * Short-link page (#425): `/s/#<id>.<key>` fetches the encrypted copy by id, decrypts it here
 * with the key from the fragment, and opens the result on the reading page as the `#doc=` link
 * it was made from, so every check and feature of the reading page applies unchanged.
 */
import '../style.css';
import '../styles/read.css';
import { openShortLink, parseShortFragment, rememberOpenedShort, type OpenFailure } from '../editor/short-link';

const title = document.querySelector<HTMLElement>('#short-title')!;
const message = document.querySelector<HTMLElement>('#short-message')!;

const FAILURES: Record<OpenFailure | 'malformed', string> = {
  malformed: 'This link is incomplete or damaged. Ask the sender to share it again.',
  missing: 'This short link does not exist. It may have been deleted by its author.',
  expired: 'This short link has expired. Ask the sender for a new link.',
  offline: 'The document could not be downloaded. Check your connection and reload this page.',
  version: 'This link was made by a newer version of TypeBridge. Reload this page to update, then open the link again.',
  damaged: 'This link is incomplete or damaged: the document could not be decrypted. Ask the sender to share it again.',
  failed: 'The document could not be downloaded right now. Try again later.',
};

function fail(reason: keyof typeof FAILURES): void {
  title.textContent = 'This shared document cannot be opened';
  message.textContent = FAILURES[reason];
}

async function open(): Promise<void> {
  const hash = location.hash;
  title.textContent = 'Opening shared document…';
  message.textContent = '';
  const link = parseShortFragment(hash);
  if (!link) return fail('malformed');
  const opened = await openShortLink(link);
  // Another short link may have been opened in this tab meanwhile: only the current one may act.
  if (location.hash !== hash) return;
  if (!opened.ok) return fail(opened.reason);
  // The reading page's Share can then offer this same short link instead of making a new one.
  rememberOpenedShort({ url: location.href, payload: opened.payload, expiresAt: opened.expiresAt });
  location.replace(new URL(`/read.html#doc=${opened.payload}`, location.href).toString());
}

// Nothing may leave the page stuck on "Opening…": an unexpected error still gets a message.
const start = (): void => {
  const hash = location.hash;
  open().catch(() => { if (location.hash === hash) fail('failed'); });
};
window.addEventListener('hashchange', start);
start();
