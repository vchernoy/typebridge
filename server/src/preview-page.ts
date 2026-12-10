/**
 * The HTML page behind a link with a public preview (#514): https://<api host>/p/<id>#<key>.
 *
 * Crawlers fetch it without the fragment and read its Open Graph tags. Browsers run the one inline
 * script, which moves the key from their own fragment to /s/#<id>.<key> on the site, so the key
 * never reaches this server. Preview text is the author's plain text, escaped here; nothing else
 * about the document is known to the server.
 */
import type { LinkPreview } from "./store";

/** The card for links without a preview: the same as read.html and /s/ (#512). */
export const GENERIC_TITLE = "Shared document · TypeBridge";
export const GENERIC_DESCRIPTION =
  "A short link to a document shared with TypeBridge. The server keeps only an encrypted copy; the key is in the link itself. Open the link to read it.";

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

// Constant, so its CSP hash is too: the site and id come from data attributes, the key from the fragment.
const REDIRECT_SCRIPT =
  "(()=>{const d=document.documentElement.dataset,k=location.hash.slice(1);" +
  "if(!d.id||!/^[A-Za-z0-9_-]{22}$/.test(k)){document.getElementById('m').textContent='This link is incomplete. Ask the sender for the whole link.';return}" +
  "location.replace(d.site+'/s/#'+d.id+'.'+k)})()";

let scriptHash: Promise<string> | undefined;
function redirectScriptHash(): Promise<string> {
  scriptHash ??= crypto.subtle.digest("SHA-256", new TextEncoder().encode(REDIRECT_SCRIPT)).then((digest) => {
    let binary = "";
    for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
    return `'sha256-${btoa(binary)}'`;
  });
  return scriptHash;
}

export async function previewPage(options: {
  site: string;
  id: string;
  preview: LinkPreview | null;
  /** The author's card with the title (#514); the site's generic image otherwise. */
  image?: string;
}): Promise<{ html: string; csp: string }> {
  const site = options.site.replace(/\/+$/, "");
  const title = options.preview ? `${options.preview.title} · TypeBridge` : GENERIC_TITLE;
  const description = options.preview ? options.preview.description : GENERIC_DESCRIPTION;
  const image = options.image ?? `${site}/og-image.png`;
  const meta = (attribute: "property" | "name", key: string, value: string) =>
    `<meta ${attribute}="${key}" content="${escapeHtml(value)}">`;
  const html = [
    "<!doctype html>",
    `<html lang="en" data-site="${escapeHtml(site)}" data-id="${escapeHtml(options.id)}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${escapeHtml(title)}</title>`,
    ...(description ? [meta("name", "description", description)] : []),
    meta("property", "og:type", "website"),
    meta("property", "og:site_name", "TypeBridge"),
    meta("property", "og:title", title),
    ...(description ? [meta("property", "og:description", description)] : []),
    meta("property", "og:image", image),
    meta("property", "og:image:width", "1200"),
    meta("property", "og:image:height", "630"),
    meta("property", "og:image:alt", options.image && options.preview ? options.preview.title : "TypeBridge logo"),
    meta("name", "twitter:card", "summary_large_image"),
    meta("name", "twitter:title", title),
    ...(description ? [meta("name", "twitter:description", description)] : []),
    meta("name", "twitter:image", image),
    "<style>body{font:16px/1.5 system-ui,sans-serif;margin:2rem;color:#1f2433;background:#f6f8fc}</style>",
    "</head>",
    "<body>",
    `<p id="m">Opening the shared document…</p>`,
    `<script>${REDIRECT_SCRIPT}</script>`,
    "</body>",
    "</html>",
  ].join("\n");
  const csp = `default-src 'none'; script-src ${await redirectScriptHash()}; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  return { html, csp };
}
