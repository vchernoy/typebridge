# Share links

Status: #39 v1 is built: the **link format** (`src/editor/share-link.ts`), the **reading page** (`read.html`, `src/read/main.ts`) and **Share document** (formerly Documents → Share link…; `src/ui/share-dialog.ts`). Plain and Markdown documents are supported, with source or rendered presentation. The design is in [#244](https://github.com/vchernoy/typebridge/issues/244).

## Where a shared document goes

```mermaid
flowchart TD
  doc["Document in<br/>your browser"]
  doc -->|Short link| enc["Encrypted in<br/>your browser"]
  doc -->|Full link| full(["<b>In the link</b><br/>document,<br/>not encrypted"])
  enc --> copy[("<b>On the server</b><br/>encrypted copy,<br/>no key")]
  enc --> key(["<b>In the link</b><br/>document id<br/>and key"])
  copy -.-|"If you add a<br/>title preview"| card[("<b>On the server</b><br/>title, description,<br/>image: public")]
```

A **full link** holds the whole document, compressed but not encrypted, after the `#`; browsers never send that part to a server, so nothing is uploaded. For a **short link**, your browser encrypts the document and uploads only the encrypted copy. The key stays after the `#` in the link, so the server cannot read the document. The server also keeps the link's id, creation and expiry times, size and a hash of its delete token. If you turn on **Show title in link previews** for a short link, the preview title, description and card image are stored on the server unencrypted, and they are public.

The dialogs say this next to the choice (#568). In short:

| Way | Where the document is kept | Internet to open it | Values the reader sees first |
|---|---|---|---|
| **Full link** | In the link itself | Usually needed: the link loads the TypeBridge reading page | The author's, or yours with **Include current parameters** |
| **Short link** | An encrypted copy on the TypeBridge server until it expires or you delete it | Needed | The same choice as for a full link |
| **Interactive HTML file** (Export…) | In the file; nothing is uploaded | Not needed | See [standalone export](STANDALONE-EXPORT.md) |

Anyone who has either link can read the document. Details: [What a link carries](#what-a-link-carries), [Short links](#short-links-425) and [Link previews](#link-previews).

## What a link carries

A shared document travels inside the link's fragment, `https://typebridge.net/#doc=1.…`. Browsers never send the fragment to a server, so nothing is uploaded. The link still appears in browser history and wherever it is pasted, and anyone with the link can read the text.

| Field | Meaning |
|---|---|
| `title` | Document title, at most 150 characters |
| `text` | Document text, exactly as written |
| `format` | Document format; `plain` or `markdown` (ActiveMD: GFM, callouts, math, calc, quizzes, charts, flowcharts and visuals) |
| `view` | How the reading page first shows it: `source` or `rendered` (presentation only) |
| `heading` | Optional `false` hides the visible page title; omitted or other values show it. A nonempty leading H1 in rendered Markdown replaces the title in the reader, embed and preview regardless of this setting. The reader otherwise keeps an accessible heading even when the title is visually hidden. The tab title and Edit copy name remain. Old readers ignore the hint. |
| `edit` | Whether the reading page offers **Edit a copy** (presentation only; it does not protect the text) |

Markdown calc supports ln, log, exp, trigonometric functions, pi and e.

Undo history and settings (theme, transliteration rules, Find options) are always local and never travel.

## Encoding (version 1)

`1.` + base64url (no padding) of the deflate-raw-compressed UTF-8 JSON of the fields above. The leading version lets later builds change the encoding while still reading old links.

## Compact encoding (version 3)

Share link… creates `3.` links (#421): `3.` + base64url (no padding) of the brotli-compressed (quality 11) JSON, packed first so that Russian letters take one byte instead of UTF-8's two. The packing keeps ASCII as it is, gives А–я, Ё, ё, —, –, «, » and № one-byte codes (0x80–0xC6), and writes every other character as 0xFF followed by its UTF-8 bytes. Inputs are optional in `3.`; like `2.`, a link that carries them opens only where snapshot initialization is supported. A link with inputs may also carry an optional `quiz` field ([Quiz attempts](#quiz-attempts-327)); builds that predate it ignore it.

A bilingual 6,185-character article (Russian and English) gives a 3,541-character `3.` link instead of a 4,866-character `1.` link (−27%); text that is mostly Russian gains a little more. Each URL carries the whole compressed document, so link length still depends on document size and how well it compresses.

- The decoder (pure JavaScript, about 60 KB gzipped with brotli's built-in dictionary) loads only when a `3.` link is opened and is cached for offline use with the app.
- The encoder (WebAssembly, about 575 KB gzipped) loads only when a link is created; the service worker caches it on that first use, not at install. If it cannot load (offline before first use, WebAssembly blocked), or the packed text would exceed the 2,000,000-byte decoding limit (each character outside the one-byte alphabet costs an escape byte), Share link falls back to a `1.`/`2.` link.
- Welcome example links and links made by older builds stay `1.`/`2.`; every build that knows `3.` still opens them.

## Limits and untrusted input

Every link is untrusted input. Decoding never throws; it returns a reason (`missing`, `version`, `too-large`, `malformed`).

- Payloads over 48,000 characters are refused before decompression.
- Decompression stops at 2,000,000 bytes for every version; for `3.` the brotli decoder's buffer growth, which block headers in the link control, is capped as well.
- Decompression stops at 2 MB of output, so a small link cannot expand into a huge document.
- JSON must have a string `title` and `text` and a format matching `[a-z0-9][a-z0-9+.-]{0,31}`. Unknown `view` falls back to `source`; a missing `edit` means allowed.
- A format this build does not know (e.g. `future-markdown`) is still decoded, so the reading page can show its raw text with a notice instead of failing.
- **Encoding refuses what decoding would refuse:** a document whose JSON exceeds 2 MB (even when very repetitive text would compress into a short link), or whose payload exceeds 48,000 characters, gets `too-large` instead of a link, and a format name decoding would reject gets `format`, so nobody is offered a link that cannot be opened.
- Links longer than 2,000 characters are allowed but should be flagged to the sender: messengers, mail clients and social sites often cut or refuse long links.

`e2e/share-link-format.spec.ts` checks that a payload made in Node decodes in Chromium, Firefox and WebKit, and that each browser's payload decodes in Node.

## Share link… (sender)

**Share document** in the common title area (the only Share entry; ▾ Documents no longer repeats it as Share link…, #459) shares the title and text shown in that window, including unsaved changes, like Export. The dialog, top to bottom ([#481](https://github.com/vchernoy/typebridge/issues/481)): what the link contains (Include current parameters, Reader options), which link (Full link or Short link), the link and Copy, then Embed and Document preview. It:

- groups presentation hints under collapsed **Reader options**, with selected settings summarized while closed; for Markdown, has **Readers see: Rendered page / Source**, defaulting to Rendered; plain documents keep source presentation, and a received document in a format this version does not know keeps the view it came with (#808);
- has **Show title on the page** (on by default); turning it off hides the title in both the preview and reading page, while retaining the tab title and the Edit copy’s name. A leading document H1 supplies the reader heading when present. Later headings keep their authored levels;
- has **Readers can edit a copy** (on by default; off hides Edit a copy on the reading page, which is presentation only);
- when short links are available (see below), offers one choice in one row: **Full link** (the default) or **Short link**. The privacy text under it follows the choice. Without the short-link API there is no choice, only the full link;
- says plainly for the full link: "Anyone with the link can read this document. It is stored in the link; nothing is uploaded. Opening usually needs the internet. The link stays in browser history and where you paste it."
- shows the full link in a read-only field and **Copy link** (if the browser refuses clipboard access, the link is selected for the device's copy command);
- offers a collapsed **Document preview** disclosure for the title and start of the text; rendered dependencies load only when opened, and collapsing destroys the preview runtime;
- offers a collapsed **Embed on another website** disclosure after the link status, with read-only iframe HTML and **Copy embed code** (see [Embedding](#embedding));
- warns when the link is longer than 2,000 characters (suggesting Short link first when it is available, then Export), and refuses a document too large for a link, suggesting Export instead;
- says when the link could not be made, and offers **Try again** beside Copy link; changing an option tries again too (#808).

Every control in the dialog is reachable with Tab; Escape or Close returns to the actual Share opener (Share document or ▾). The direct path is Share document → Copy link: two activations, including in source, Rendered, comparison and Focus windows. Sharing does not acquire source editing ownership.

## Short links (#425)

When the short-link API is configured (`VITE_SHORT_LINK_API` at build time), the Share dialog offers **Short link** next to Full link. Choosing it shows the short-link privacy text ("Uploads an encrypted copy of this document, kept on the TypeBridge server until it expires or you delete it…"), **Expires in** and **Create and copy**, and sends nothing until Create and copy is pressed. That one action uploads, shows the link in its own field (on a phone, on its own row so it can be read whole) and copies it; where the browser refuses the clipboard, the link is selected and the status says so. **Copy** copies it again. The long link stays the default and keeps working offline and without any server. Until the API is deployed (see [SHORT-LINKS-DEPLOY.md](SHORT-LINKS-DEPLOY.md)), production builds leave the variable empty and show no short-link UI.

- **Link.** `https://typebridge.net/s/#<id>.<key>`, about 59 characters whatever the document size.
  - `id` is 10 random base62 characters chosen by the server.
  - `key` is a fresh random 128-bit AES-GCM key, 22 base64url characters.
  - Both are in the fragment, so loading `/s/` tells no server which document is opened. Only the page's own `GET /api/v1/s/<id>` sends the id, never the key.
- **What is uploaded.** The blob is the version byte `1`, a 12-byte IV and the AES-GCM ciphertext of the bytes of the compact `3.` payload: the same packed and brotli-compressed document as the long link. A document without a `3.` link (the encoder failed to load) or above the long-link size gets no short link.
- **Opening.** `/s/` decrypts in the browser and replaces itself with `/read.html#doc=3.…`, so every check and feature of the reading page applies. The long link therefore ends up in the reader's browser history, as if they had received it directly.
  - An unknown or deleted id, an expired link, a wrong key or tampered blob (AES-GCM authentication fails), being offline and a newer blob version each show their own message.
- **Expiry.** The sender chooses 1, 3 or 7 days (default 3). These choices must match the server's `FREE_EXPIRY_DAYS`.
  - **Owner key.** In **Settings → Short links → Owner key**, the owner of the site can save a key in this browser (localStorage `typebridge.shortLinkOwnerKey.v1`). The key adds **Never**, is sent only as `Authorization: Bearer` to the API, and is never put in a link. A wrong key is reported.
  - **Signed in on the owner plan** ([#435](https://github.com/vchernoy/typebridge/issues/435)). In builds with accounts, choosing Short link while signed in asks the API once which expiries the account's plan allows; the owner plan adds **Never** without an owner key. The session token is sent only with an expiry beyond the free ones or a public preview, so other free links stay anonymous; a saved owner key is used instead when there is one. If the sign-in has ended, the dialog says so.
- **Daily total.** The server makes a limited number of short links without an account in one UTC day ([settings](SHORT-LINKS-DEPLOY.md#what-the-api-does)). When the day's total is used up, the dialog says "Short links are busy today. Use a full link instead." Full links need no server, so they keep working.
- **Deleting.** After creating a link, the small **Delete this link** action under it removes it from the server. Every link made in this browser and not yet expired is also listed in **Documents → Shared by me** ([below](#shared-by-me-568)), including after the dialog was closed or an option changed; the Short link panel says where to find them. When the browser blocks site storage, a link can be deleted only while its dialog stays open, and the dialog says so. Changing a reader option withdraws the made link from the field above, because it no longer matches the long link.

### Shared by me (#568)

**Documents → Shared → Shared by me** lists the short links made in this browser, newest first, until they expire: title, creation time and expiry, with **Copy** and **Delete**. It reads localStorage `typebridge.shortLinks.v1`, so every editor window and the reading page add to one list. If clipboard access fails, the link is shown selected for manual copying.

- **What is kept.** For each link: the id, delete token, creation time and expiry, the title of its [public preview](#opt-in-preview-with-the-documents-title-514) or that it has none, and since #568 also the whole link **with its key**, the document's title and its local id. This stays in this browser: the server still never gets the key. An old shared version can therefore outlive the document here, until the link expires or is deleted.
- **Private.** For a private document, in Private session, and on the reading page also when remembering shared documents is off, none of the link, titles and document id is kept. Such a link offers only Delete (and Remove preview when it has one). The same happens when the document becomes private, or another one is opened in its window, before the upload ends, and when browser storage is too full for the link and title.
- **Clearing.** Clear local data removes the links, titles and document ids of the whole list; Clear saved data, or deleting the saved copy when a document goes private, does so for that document's links. The id and delete token stay, so Delete still works. Deleting a document keeps its links in the list.
- **Expired** records are erased from storage when the list is read, which happens when an editor window starts and when Documents opens.
- **Links made earlier**, private ones and cleared ones show their id and "Copy is not available for links made earlier, for private documents, after saved data was cleared, or when browser storage was full."

## Embedding

Copy embed code produces `<iframe src="…/embed.html#doc=…" width="100%" height="450" style="border:0" loading="lazy" referrerpolicy="no-referrer" title="Interactive document">`. It carries the same payload as the link, including Include current parameters, so anyone who can read the host page's HTML can decode the document, just like anyone holding the link.

`embed.html` is a minimal reader for that iframe. Above the document it shows a compact app-owned attribution, **Embedded document · TypeBridge**, saying the document's author provides the content and advising against entering passwords or payment details; it stays when the author hides the heading and on unsupported-format and error views. Only TypeBridge's own first-visit example leaves it out: the frame the welcome dialog builds on the same origin (#677). Any other page that frames `embed.html`, another TypeBridge page included, keeps it (#755). The host page decides how the frame is sized and cropped, so this is a label, not a guarantee that every visitor sees it. It shows the title (hidden when the sender turned it off or rendered Markdown starts with a nonempty H1; `$…$` titles typeset) and the document, with the same view rule, sanitized renderer, failure messages and unknown-format notice as the reading page. It has no Edit a copy, Share, remembering or reader-input storage: it writes nothing to storage, registers no service worker and makes no requests beyond loading TypeBridge's own assets. Local anchors (heading links such as `[x](#heading)`, which have targets since ActiveMD 0.6.2) and footnote links, including Unicode labels, scroll inside the frame without replacing the `#doc=` fragment; other links open in a new tab. The frame has a fixed height: a host page that wants another size edits the `height` attribute (automatic resizing is not implemented). Hosts that strip iframes from posted HTML (many comment boxes, chat apps and some hosted blogs) cannot show it; share the link there instead. A site that adds a `sandbox` attribute to the iframe needs `allow-scripts allow-same-origin`: without the second the browser refuses the render Worker, and the frame shows the source.

Automated Chromium/Firefox/WebKit coverage also loads the actual embed entry inside
a parent page served on a different loopback port. It checks same-origin-policy
isolation, keyboard-driven calculations, frame-local footnotes, an unchanged
payload fragment, no referrer, and no storage/service-worker access or requests
outside the two local origins. This is a cross-origin, same-site harness: it does
not establish real CMS compatibility or cross-site storage-partitioning behavior.

Medium integration is unverified; see the [Medium feasibility report](MEDIUM-EMBEDS.md)
for provider requirements, fragment disclosure and the remaining published-article test.

### Embed a calculator in MkDocs

1. In TypeBridge, open **Share document** and choose **Full link**. Leave
   **Include current parameters** off for the author's defaults, or select it to
   share the values shown in Preview. Anyone who can read the Markdown or the
   published HTML can recover the document and any included values.
2. Expand **Embed on another website** and choose **Copy embed code**.
3. Paste the entire `<iframe>…</iframe>` into `docs/index.md` on its own line,
   with a blank line before and after. Keep it unindented and outside code
   fences so MkDocs treats it as HTML. Keep the full `#doc=` fragment in `src`.
4. Run `mkdocs build --strict`, then `mkdocs serve` and open the local address
   it prints. Change an input and check that the result updates inside the page.

Start with `width="100%"` and `height="450"`. If the result falls below the
controls and readers have to scroll inside the frame, try `height="700"` and
check again at phone and desktop widths. The height is fixed in pixels even
when the content wraps. Give the iframe a specific `title`, such as
`title="Compare phone plans"`, so screen reader users can identify it.

[Verified with MkDocs 1.6.1 and desktop Chrome](https://github.com/vchernoy/typebridge/issues/385#issuecomment-7800288162)
using the default theme on a local server. MkDocs passed the HTML through
without a plugin. The browser loads the interactive reader from TypeBridge.
Check the deployed page too. If the host removes the iframe or its content
security policy blocks the reader, offer the regular share link instead.

## Link previews

`read.html` and `/s/` carry Open Graph and Twitter card tags, so a pasted link shows a card
(TypeBridge image, "Shared document · TypeBridge" and a one-line description) instead of a bare URL.
The card is the same for every link: crawlers fetch the page without its `#fragment`, which holds
the document (full links) or the id and key (short links), so they cannot know the title, and
nothing about the document is put on the server for them. There is no `og:url`, so each link stays
its own post; `noindex` still keeps the pages out of search results. Sites cache cards: a link
posted before this change may keep the bare preview until the site refetches it (Facebook: Sharing
Debugger → Scrape Again).

### Opt-in preview with the document's title (#514)

A short link can carry its own card. With an owner key saved, or signed in (the reading page offers
sign-in), **Short link** shows **Show title in link previews**, off by default. Checked, it offers a
**Preview title** (prefilled with the document title, up to 120 characters) and an optional
**Preview description** (empty unless typed, up to 200). Its note says what this means: the title
and description are stored on the TypeBridge server as plain text and are public. The document
itself stays encrypted as before.

Such a link reads `https://api.typebridge.net/p/<id>#<key>`: the id is in the path, so crawlers
can ask for the card, and the key stays in the fragment. The short-link Worker answers `/p/<id>`
with a small page holding the card's Open Graph and Twitter tags. Its one inline script (allowed by
a CSP hash) sends the browser on to `/s/#<id>.<key>` on the site, which opens the document as any
short link does. A link without a preview, or one that is unknown, expired or deleted, gets the
generic card, and `/s/` explains the problem. The card is cached for 5 minutes on our side; social
sites keep their own copies.

The server accepts preview text only with the owner key or a signed-in session, as one line of
plain text: control and format characters are dropped, and the text is HTML-escaped on output.
Anonymous links cannot publish a preview. The preview is stored with the link (`preview_title`,
`preview_description`; migration `0003_link_previews.sql`) and is deleted or expires with it.
`VITE_SHORT_LINK_PREVIEW_BASE` can point preview links at another host serving the same Worker;
by default they use the API's origin. Re-sharing from a page opened through `/p/` offers the `/s/`
form of the link.

**Always deletable.** A preview link is offered only where this browser can keep the link's delete
token. Documents → Shared by me lists the link, and it can be deleted from there. Where site data is
blocked, the checkbox is disabled with an explanation. If keeping the token still fails when the
link is made, or the dialog moves on before the link is handed out, TypeBridge deletes the link at
once. If that delete fails too (offline), the dialog says so and TypeBridge keeps trying while the
page is open: when Short link is opened again, before each new link, and once more with `keepalive`
as the page closes (#521). And a preview link never depends on that alone: one with an expiry beyond
the free ones (Never, for the owner) is created for one day first. Its expiry is extended with
`PATCH /api/v1/s/<id>` (owner key or owner session) only after its delete token is kept. A link
whose token could not be kept is therefore gone within a day even if every delete fails. Before the
extension is asked for, the kept record is rewritten as one that may never expire (`expiresAt: null`,
marked unconfirmed), and the extension is asked for only if that write succeeds. So the link stays
listed whatever becomes of the request. After the server confirms, the record gets the real expiry.
If the server refuses, the link keeps its one day, the record goes back to it, and the dialog says
so. If no answer arrives (the reply may be lost after the server applied it), the record stays
unconfirmed, Shared by me shows "Expiry not confirmed", and the dialog does not claim one day. Deleting
a listed link that the server no longer has (it expired, or was deleted elsewhere; the server
answers 403 `forbidden` to the token it issued) removes it from the list instead of failing forever.

**Removing the preview, keeping the link.** Documents → Shared by me shows such a link as `…/p/<id>`
with its public title and a **Remove preview** button beside Delete. It calls
`DELETE /api/v1/s/<id>/preview` with the link's delete token. The server clears the title and
description and deletes the card image. The posted `/p/<id>#<key>` address still opens the document,
and crawlers get the generic card. Our card disappears within 5 minutes; sites that already showed
the preview may keep their own copy. A preview cannot be edited: make a new link instead. The
records of links made before this was added do not say whether there is a preview. Such a link is
listed with "May have a public preview" and the same button, which is safe to use when there is
none ([#622](https://github.com/vchernoy/typebridge/issues/622)).

**The card image.** With the preview on, the dialog draws a 1200×630 card (the title in large
type, the description below it, the TypeBridge logo and name at the bottom, the brand colours on
the left edge) on a canvas in the author's browser, and shows it under the fields as they type.
After the link is created, the card is uploaded with `PUT /api/v1/s/<id>/preview-image`. The link's
delete token authorizes this, so only the browser that made the link can upload it. Then the link
is copied. The Worker only checks that the upload is a 1200×630 PNG of at most 400 kB, stores it in
R2 next to the ciphertext (`p/<id>.png`), and deletes it with the link or its preview. The preview page's
`og:image` is `/p/<id>/og.png`; without an uploaded card, or once the link or its preview is gone,
that address redirects to the site's generic `og-image.png`. The card is drawn in the browser because rendering
text in the Worker would not fit the Workers Free plan's 10 ms CPU limit per request. Like the
title, the image is public.

## Reading page

`/#doc=…` forwards to `/read.html#doc=…`; the fragment stays in the browser. Pasting a share link into a tab that already shows TypeBridge at `/` forwards too, since only the fragment changes. The page shows the title and document, with **Share** (the primary action) and, when the sender allowed editing, an **Edit** link drawn as a secondary button, top right and kept in view while scrolling (Share appears once the document is ready; its place is kept, so Edit does not move), and **Written with TypeBridge** below the document. It honors the sender’s source/rendered view choice without a reading toolbar. Source presentation preserves the text, line breaks and spaces as written. Rendered Markdown dynamically loads active-md and inserts only its sanitized output, with KaTeX `trust: false` and MathML output. Raw HTML is dropped, dangerous links are filtered, and remote images are links that require a click. If rendering fails or takes longer than 3.5 seconds, the page automatically shows the source with a notice; rendering runs in a Worker, so the page never freezes. Accepted inputs can be saved in a separate local record. Local saves leave source and existing links unchanged. You can explicitly include a snapshot of accepted inputs in a new link. See [Shared reader inputs](#shared-reader-inputs-324). Editable Preview inputs are stored separately when permitted, as described below. Only `{{…}}` placeholders inside math and `:value[…]` bindings are live; typed-in numbers stay as written, including numbers in a second `aligned` block. For example, `{{final | fixed:2}}` updates with the same formatting as `:value[final]{format=fixed:2}`. It opens offline once TypeBridge itself (`/` or the editor) has been opened in that browser, which installs offline support; the reading page does not install it, so opening only share links does not.

Markdown titles typeset inline `$…$` in the visible page heading, including with a source body. Titles do not interpret Markdown or live `{{…}}` bindings; display fences and invalid TeX remain plain text. The browser tab, title input, Documents list, share preview and export names keep the original plain title, with the same 150-character limit. Plain documents are unchanged.

- **Valid received links are remembered locally by default** in Documents → Shared with me, separately from editable drafts. The Local shared library disclosure on the reader explains this and offers the same remembering preference as Settings. Private session or opt-out prevents automatic content writes; failed preference reads deny writes. Existing items remain until removed. Re-enabling does not save this page retroactively: use Remember explicitly or reopen in a fresh page. Accepted shared-reader inputs are saved separately when permitted (see below).
- **Edit** (shown unless the sender turned it off) can select an exact clean existing editor after fresh owner/source/privacy/lock checks. It leaves the shared page open and preserves current calc inputs on both surfaces. The status says to switch to the existing TypeBridge window if the browser did not bring its tab forward. No source, history or backups are changed.
- If no activation commit was sent, or the owner confirms non-activation, Edit uses the atomic safe-copy fallback: reuse an exact unowned match or save a new document. Private/owned/recovery candidates and unapplied changes stay ineligible in that fallback. Recovery inspection is a conservative localStorage/own-sessionStorage snapshot, not an atomic cross-storage guarantee; unreadable storage disables reuse, and no backup is deleted. Unowned matches use lexical document ID order. It opens `/?open=<id>` and reports whether an existing document was opened or a new copy saved; at the four-window cap the copy is saved with guidance to open it from Documents after closing a window.
- **An unknown activation result never automatically creates a copy.** Edit stays disabled for that unresolved action; **Check status** asks about the same activation without retrying it. **Create new copy** warns that the existing document may already be open and asks for confirmation before making a separate copy. Late old replies cannot change that new action. Hash/navigation/privacy/clear changes cancel pending work; a restored page keeps an unresolved warning in memory, with Check status disabled if its old transport was abandoned. Protocol state is not saved across a full reload. Sender-disabled Edit does not probe or create anything.
- **A link that cannot be opened explains why:** it has no document, it was made by a newer version, it is too large, or it is incomplete or damaged (messengers sometimes cut long links). A format this version cannot show yet is displayed as its raw text with a notice.


Markdown support delivers #244 proposed steps 2–4 through the editor-format/view and
sharing/reading PRs. No author code runs, and no local-image, rich-editor or print/PDF support
is included. Unknown formats still show source with a notice. Reading remembers the validated received payload in IndexedDB when permitted; it never
creates an editable draft. Only Edit a copy creates or safely reuses an editable document.
The app shell is precached; renderer assets cache on demand. A first Markdown render needs
connectivity, and later rendering works offline after those assets have been used online.


Rendered reading supports [numeric radio groups and dropdowns](examples/delivery-choices.md). A saved choice that is no longer offered falls back to its calc default. Rendered reading uses compact number controls sized from their declared ranges, with sentence-sized, normal-weight input text. Math prefers Fira Math, with locally installed STIX Two Math, Cambria Math or Latin Modern Math as fallbacks. TypeBridge bundles Fira Math 0.3.4 (99,332-byte WOFF2, SIL OFL 1.1; [licence](../public/fonts/FiraMath-OFL.txt)) for devices without it. The renderer loads it from this site only when math needs it, tries local Fira Math first, and caches the asset on demand for offline use after its first online render. Fraction fences use a MathML minimum derived from their enclosed layout height, refreshed after font loading and live math changes; explicit authored size limits are preserved. Plain documents load no math font; active-md itself remains font-free. Long display formulas scroll in their HTML wrapper, with a fading edge only where more content remains. Short formulas have no fade.

The six callout kinds have distinct theme-aware borders, tinted backgrounds and title colours; details keep a neutral border. Shared-page Edit and TypeBridge attribution links use the theme accent, hover emphasis and keyboard focus outline. These presentation changes do not save reader input values or change the shared source.


## Local shared library and reader state (#322)

The [research design](adr/322-local-reader-state.md) proposes automatic local remembering,
separate reader-input sidecars, privacy/opt-out and deletion rules, and safe editable-copy
reuse. It records current API limitations and the ordered #323–#326 acceptance matrix.
The shared-library slice (#323) implements automatic remembering with an explicit opt-out;
Shared rendered inputs are persisted separately in #324 when permitted; editable-document inputs are persisted separately in #326; quiz attempts are saved in the same records since #327 (see [Quiz attempts](#quiz-attempts-327)).


## Local Shared with me library (#323)

The exact validated version-prefixed payload identifies a received item, independent of the
root/read.html route. Different compressed payloads or hints remain distinct. SHA-256 is
only a lookup value; full payload equality is checked in the write transaction. Reopening
updates last-opened time without adding a row. Unknown formats retain source fallback.

Documents has a separate searchable Shared with me collection. Links with exactly the
same title, source and format appear in expandable groups; different presentation hints
remain individual received links. Single items keep a direct title link. Search covers
immutable source/title/format and presentation labels, with matching groups expanded
temporarily. It never searches this recipient's saved input sidecars. Every link opens
its original read-only page in a new tab. Actions can copy that exact received payload
as a link on this site's origin, or confirm individual removal. Copy never includes
recipient-local inputs or current editable/private source. If clipboard access fails,
a selected read-only original URL allows manual copying. Individual removal checks
the expected payload inside its transaction; changed records require review rather
than deleting an unconfirmed replacement. Group
actions offers confirmed removal of all received links and their saved reader inputs,
while preserving editable copies. Changed membership requires a fresh decision;
storage failures cannot commit partial group removal. Input-bearing v2 links are accepted and grouped as distinct received variants. Unavailable stored links remain
visible with a safe individual removal action. Removing an item also removes its
reserved reader sidecar, never an independent editable copy. No account, sender identity
or cross-device sync is implied. A maximum of 100 items / 10 MiB of payloads is retained;
capacity, quota or storage failure leaves the link readable but not remembered. No silent
eviction. Browser storage may be cleared or evicted; this library is not a backup guarantee.

Clear local data deletes received items along with the existing content stores, closes
reader connections and reloads old pages. The one-load cleared notice suppresses automatic
remembering of the erased link after that reload; explicit Remember can save it again.
Removal invalidates remembers already computing their digest through a transactional
library epoch; a later deliberate open may remember the link anew. Settings, including
remembering opt-out and Private session, remain separate from content erasure. Source/plain
readers still download no renderer or font. Offline reopening requires the existing shell
service worker to have been installed by opening TypeBridge; no new network service exists.

Removal and global Clear local data publish a content-free localStorage cancellation
token before their write transaction or database deletion. Readers capture it before initial decoding (and explicit Remember captures a
fresh token); validation/open/hash delays cannot adopt a later removal as their baseline.
The transactional epoch still orders removals against final writes. An unreadable token
denies remembering; an unwritable token refuses removal/erasure with an error. The marker contains
no document identity or content and may survive content erasure.


## Shared reader inputs (#324)

The [snapshot contract](adr/349-shared-input-snapshots.md) covers compatibility,
initialization, reset and copy/privacy boundaries. The shared reader can already
include accepted inputs through [Re-share current parameters](#re-share-current-parameters-372).
In the editor, open Preview to load the current inputs, then choose Share and
check **Include current parameters**. The option starts unchecked. The text under it
says which values readers start with, and changes with the checkbox. It uses the
accepted values for the exact source at the time you open Share, including when
you return to Edit without changing the source. If the editor has no accepted
values for this source yet, Share can still create a source-only link. Quiz
attempt seeds are omitted from the input snapshot; the same checkbox also
includes current quiz attempts (see [Quiz attempts](#quiz-attempts-327)).

The snapshot includes accepted numbers, text fields, checkbox groups, multiple selects,
ordered arrays and records, including inputs updated by buttons. A fresh reader
gets the checked selections and computed scenario when the sender opts in.
Unchecked links start with authored defaults. Both full links and encrypted
short links use this same snapshot. Old numeric links still work. Older builds
that do not support structured snapshots cannot open links containing them.
The installed ActiveMD version determines which input shapes a document can declare.

The inner snapshot and stored row use version 1 for numeric values and empty
resets, version 2 for arrays or records with no text leaves, and version 3
if any value is a string, even inside a record or array. The link prefix stays
unchanged. Earlier builds cannot open snapshots with text. The Share dialog
flags text parameters because anyone with the link can read included values.
Each array allows 256 elements, with 2,000 array slots across the snapshot.
Nested values are limited to 32 levels, 8,192 nodes and 256 fields per record.
Each leaf is a finite number or a Unicode string of at most 4,096 UTF-8 bytes.
The host preserves order, repeated items, whitespace and leading zeros.
ActiveMD rechecks input shapes, ranges and available options during restore.
A saved number for a field now declared as an array is skipped.

Rendered shared pages restore accepted inputs, including model-only inputs, from
one versioned record keyed by the exact remembered shared item. Source, payload, authored
defaults, editable documents and history stay unchanged. Local saves never write to
the URL. Readers can explicitly include the current values when creating a new link.
The runtime validates names and current ranges before the staged reading area is revealed.
Invalid/incompatible records use defaults and stay memory-only; storage loading is bounded
to two seconds so a blocked database does not prevent reading. No renderer is loaded for
plain/source reading. Editable Preview persistence is described below; quiz attempts are saved in the same record (see [Quiz attempts](#quiz-attempts-327)).

The default-on remembering preference and Private session gate both library and input
writes. Preference read failure denies writes. Opt-out/privacy/removal freezes that mount's
saving; re-enabling does not retroactively save its private values. Reopen to start a new
allowed mount. Existing saved values remain until reset, item removal or global clear.

Only accepted model snapshots are saved, after 500 ms debounce. Invalid control text is
never persisted. Each record permits 256 name/value pairs, 128-character names and
64 KiB UTF-8; the 100-item library bounds shared sidecars to at most 6.25 MiB. Oversize,
quota and other failures leave current values usable in memory. Hidden-page flushing is best effort; navigation/destroy cancels queued work.
Closing, reloading or crashing before a transaction completes can lose recent changes;
wait for Inputs saved on this device before leaving.

Whole-snapshot revision CAS prevents stale tabs overwriting saved values. Metadata-only
notifications show Load saved values / Keep these values; remote edits never replace the
current controls automatically. Keep explicitly rereads the winning revision before retry;
another concurrent change can conflict again. Reset inputs to defaults writes an empty
snapshot with a new revision, so an old queued save cannot undo reset. Removal deletes the
item and sidecar atomically and invalidates pending writers; global clear closes old readers
and reloads them through the existing clear lifecycle. No tombstones outlive removed items.


## Editable rendered inputs (#326)

Each saved editable document has its own local input state, separate from source, history and shared links. Switching Edit/Rendered, remounting after source edits and reopening restores compatible input names and current ranges. Two documents with identical Markdown remain independent. Plain documents still load no renderer.

Autosave-off/private and unsaved documents keep inputs in memory. Inputs entered in a new document before its first save are saved once that save finishes. Any permitted Rendered window can save the document’s inputs, including a comparison window or a window where source is read-only because another window edits it. This does not acquire source ownership or change source/title/history. Concurrent input edits use independent revisions and explicit conflict resolution. Privacy or preference-read failure freezes that editor's cached state even after re-enabling: reload to resume permitted saving from the public baseline. Storage failure leaves the current inputs usable. Wait for Inputs saved on this device before leaving; rapid navigation or a crash can lose the latest changes. Reset inputs to defaults clears the sidecar, quiz attempts included; deleting/clearing a document removes it too. Quiz attempts are saved in the same sidecar (see [Quiz attempts](#quiz-attempts-327)).

## Quiz attempts (#327)

Rendered documents remember each quiz group's attempt with the inputs: Not started,
a started draft (the drawn numbers, choice order and answers typed so far, including unfinished
text such as `1.`) or a checked attempt (the same numbers, answers, feedback and score). The
state comes from ActiveMD's quiz state API (`mounted.quizState()` / `onQuizState`) and is
restored with `mount({ quizState })` before the staged page is revealed. TypeBridge stores no
answer key and does not grade; Retake and a seeded variant's new draw remain ActiveMD's.

- **Storage.** The optional `quiz` field of the existing reader-state record (`editable:<document
  ID>` or `shared:<item ID>`) holds `{ version: 1, groups }`, without Not started groups: at most 64
  groups and 64 KiB UTF-8. It is written with the inputs (same revision, 500 ms debounce, conflict
  handling) and only when the inputs would be written: Private session, private or unsaved
  documents, opted-out remembering and failed preference reads keep attempts in memory only.
  Deleting a document, removing a shared item and Clear local data remove it with the record.
  Moving data from the old domain copies inputs and skips attempts.
- **Reset inputs to defaults** returns every quiz to Not started (ActiveMD's `resetInputs`) and
  writes a record without quiz state.
- **Restoring does not draw again.** A seeded attempt keeps its snapshot's seed; only Start or
  Retake draws a new variant.
- **Edited quizzes start over.** ActiveMD fingerprints each group (its questions, answers, choices,
  conditions, the inputs it reads and the document's calc source, but not source positions).
  Editing prose elsewhere or moving the quiz keeps the attempt; editing that group or any calc
  drops it, and the group shows Not started. Best-effort restoring of compatible answers from an
  edited quiz is not supported by the runtime, so TypeBridge does not attempt it. Other groups
  keep their attempts.
- **Sharing.** With **Include current parameters** checked, editor and reading-page Share also put
  the current attempts in the link as a `quiz` field next to `inputs` (versions `2.` and `3.`; never
  in a link without inputs, so source-only links are unchanged). The dialog says when quiz answers
  and results are included. A started attempt keeps its own copy of the inputs it read at Start and is
  graded with them, so when an input was changed afterwards the link holds both values; the dialog then
  names the older ones ("Started quizzes keep their older x = 2.", #598). The field is optional and older builds ignore it, so the link stays
  readable there without the attempts. A malformed, unknown-version or oversized `quiz` field is
  dropped and the link opens with its inputs; ActiveMD then drops any group that does not fit the
  document. Anyone with the link can see the answers in the attempt, as they can see the source.
- **Precedence.** As for inputs: a new recipient starts from the link's attempts; once the recipient
  has a saved record for that shared item (any change, Reset included), the record wins as a whole,
  and an empty Reset record does not bring the link's attempts back. The embed frame shows the
  link's attempts and saves nothing. Edit a copy does not take attempts: a new editable copy starts
  its quizzes Not started.

## Re-share current parameters (#372)

A valid shared reading page offers **Share** independently of **Edit**. It captures
its title/source/format/presentation and the live model's accepted values
when opened. **Include current parameters** is explicit and off by default; checking
it includes a bounded snapshot with the schema described above. Unchecked links omit reader values
and use authored defaults. Invalid/uncommitted control text, computed outputs,
history and settings are excluded. Nothing is uploaded. Private/opted-out readers
can explicitly re-share without saving locally or taking source ownership.

A new recipient initializes accepted parameters before revealing controls/results.
Existing recipient-local saved state wins as a whole, including an empty Reset record.
**Reset inputs to defaults** uses authored source defaults, not the link's starting
values. The original URL/library item never changes; re-sharing creates a new immutable
variant. Library grouping/search recognizes its incoming parameters, never local sidecars.
Older clients reject version-2 links explicitly; source-only/plain paths load no renderer.

### Re-sharing a page opened from a short link

When the reading page was opened from a short link (`/s/#…`), the Share dialog first offers
**The short link you opened**: the same link, with Copy link and, where the browser has one, the
device's share sheet (**Share…**, `navigator.share`). It shows when that link expires ("Never
expires" when it does not), read from the API's `X-Expires-At` header when the page was opened.
Nothing is uploaded and no expiry is asked: it is the same link, with the document and options
it was made with, not the reader's changed parameters. **Or make a new link** follows with the
usual options, for a different expiry or current parameters. `/s/` keeps the link for this in
`sessionStorage` (`typebridge.openedShortLink.v1`: the link, the payload it opened and its
expiry), so it is offered only in that tab, only for the same document and only until it expires.
The full link row also has **Share…**. **Share…** appears only on touch devices
(`pointer: coarse`) whose browser has a share sheet: desktop browsers often lack it or refuse it,
and Copy link covers them. If the sheet is refused (other than cancelled), the link is copied instead.

### Longer short links from the reading page

The reading page has no Settings, so when **Short link** is chosen and nobody is signed in, the
dialog offers **Sign in for longer links** under the expiry list. Nothing about the account is
loaded or sent before it is pressed: a reader who only reads never contacts the sign-in service or
the account API. With a session already in this browser (signed in on the editor), it completes
without asking anything. Otherwise it asks for the email code as in Settings → Account. Share
reopens with the current options after sign-in or cancellation. After successful sign-in, the list
shows the expiries the plan allows (Never for the owner plan). A saved owner key still adds
Never on its own, and then no sign-in is offered.
A newly created editable copy uses the link’s parameters when Private session is
off. The copy keeps its own input state from then on. If a matching local document
is reused, it keeps its own inputs. Reset restores authored defaults. During
Private session, Edit asks before creating a source-only copy.

Re-share inherits the received Edit a copy hint. If off, it stays off and its checkbox
is disabled; if on, the recipient may keep it or turn it off for the new link. This
is presentation behavior, not protection against manually copying visible source.

Edit progress, existing-window activation results and uncertain-activation recovery
actions appear directly below the shared-page header, before long document content.
Browsers may refuse foregrounding another tab; the result explains where the existing
editor was opened without silently making a duplicate copy.
