# Current UI

This describes the implemented workspace. [#123](https://github.com/vchernoy/typebridge/issues/123) records the approved layout; [#137](https://github.com/vchernoy/typebridge/issues/137) tracks follow-up improvements. Future product ideas remain in the [PRD](PRD.md) and [roadmap](ROADMAP.md).

## Normal workspace

The top bar contains a small TypeBridge heading, the document title edited in place, a ▾ **Documents** menu, compact save state, **Latin / Кириллица** typing switch, Focus and Settings. The switch is a real checkbox with the switch role and accessible name “Кириллица”; its description gives the configured shortcut. Clicking a word chooses that typing mode; Space toggles it. Shortcut labels (hint, tooltips, Settings picker, shortcut sheet) follow the platform: Apple symbols in Apple order with no separators on Mac, iPhone and iPad (⌘E, ⇧⌘Z, ⌘F), words joined by + elsewhere (Ctrl+Shift+Space). The visible hint appears only where a keyboard is likely: it is hidden at 640 px and below and on touch-only devices (no fine pointer), where the switch is tapped; it stays the switch's accessible description everywhere.

A first Enter that takes editing from another window inherits the current line’s spaces/tabs just like an Enter in the editing window (#639). Shift+Enter keeps a literal newline, including when keys wait for the handoff. A virtual keyboard’s line-break input follows the same indentation path. Undo restores the replaced text and selection in one step.

The document menu lists saved documents. Its actions are compact full-width rows under small headings (Export…, a single row, has none), so the panel reads top to bottom instead of as wrapped buttons (#459):

- **+ New** beside Search is the panel's primary button (accessible name **New document**).
- **This document**: Rename…, **Format:** Plain text / Markdown, Open in another window (the single editor only), **History…** ([below](#document-history-37)), and Save to account in builds with accounts.
- **New from…**: **From template or example…** (#390, #568: a dialog of bundled documents. **Templates to fill in** are a price quote form, a lesson with a live formula and a quick self-check question; **Examples: create your own copy** are the documents of [docs/examples](examples/README.md): phone plans, trip budget, delivery calculator and quick quiz. Choosing one saves it as a new Markdown document under its own title and opens it in Edit (an example's text is loaded then, and the status line says so meanwhile), while Cancel or Escape creates nothing) and Import… (`.txt`, `.md` or `.typebridge.json`; a `.md` file becomes a Markdown document).
- **Export**: one **Export…** button opens a small menu (`role="menu"`) of **TXT**, **Markdown** (the text as a `.md` file), **JSON** and **Interactive HTML** (#386: one self-contained file that works offline from disk with live controls and math; when there are inputs or quiz answers, a dialog asks whether it starts with the author's values, the default, or the current ones; see [standalone export](STANDALONE-EXPORT.md)), and **Copy for ActivePress** (#508: after a short confirmation, the whole Markdown document goes to the clipboard as one block for an ActivePress lesson or site page; disabled with a reason for plain text and empty documents; see [Copy for ActivePress](ACTIVEPRESS.md)). Enter, Space or ↓ opens it on the first format (↑ on the last), ↑/↓/Home/End move, Tab closes it, and Escape closes only this menu and returns focus to Export…. Export… itself keeps Documents open; choosing a format closes Documents like any other action.
- **Shared** (**Account & shared** in builds with accounts): Open from account… and the **Shared with me** disclosure, above the danger zone.
- **Danger zone**, last and behind a red divider, in red: **Clear saved data…** (accessible name “Clear saved data for this document…”) and Delete…. When Delete… is disabled, a short line under it, also its tooltip and accessible description, says why: Preview is shown (“Switch to Edit to delete this document.”), the window is the read-only comparison view, another window is editing the document, the browser cannot lock documents for editing, or editing is just moving to this window or another document (“Wait a moment: this window is getting ready to edit.”).

Sharing lives only on the top-bar **Share document** button, which makes a link that opens the document as a
read-only page ([sharing](SHARING.md)); Documents no longer repeats it as Share link….

**Open in another window** ([#159](https://github.com/vchernoy/typebridge/issues/159) W2,
[ADR](adr/159-comparison-window.md)) opens the latest committed saved copy in a second window or tab
(`/editor.html?doc=…&mode=view`) as a read-only companion showing **Saved version · Read-only**; browsers may
open a tab rather than a window, and a blocked pop-up leaves your text untouched with guidance to allow
pop-ups. Unsaved typing is never sent; with no saved copy a dialog explains and offers Cancel only, and never
turns on Autosave.

The companion cannot edit, convert, replace, undo, create, import or delete, never saves source, and can
switch to other saved documents; Find, Go to line, selection, copy and export still work. It refreshes to the
latest saved version when another window saves, renames or deletes the document (**Updated to the latest saved
version**, or the missing state after a delete); the badge tooltip names the represented revision, and
focusing the window rereads storage if a message was missed.

An editing window with unsaved or private text is never replaced: it shows **A newer saved version of this
document exists in another window. Your text here has not been changed.** (#159 W3).

Only one browser tab edits a document at a time (#159 W4). A second ordinary window or tab on the same
document looks like a normal editor: it shows the saved text with the usual **Saved** state and no read-only
badge or notice. Clicking or typing in its text or title, or using Undo, Redo, Delete, Convert, Clear or
Replace there, moves editing to that window first, so any window can edit and rename. Only one window holds
editing at a time; the others follow its saved text.

**Focus handoff (#175 step 4):** clicking or typing in the text of the window that is not editing asks the
editing window to flush and yield; the new owner rereads saved text (or receives unsaved text in memory within
the same tab only), and keys typed during the handoff are kept. Across real tabs, private/unsaved text is
never sent — the reader shows **Edit here** with a warning instead. A suspended owner may be taken over after
a short wait. When the editing window closes or switches away, the read-only window can also become the editor
when focused (**You can edit this document in this window now.**).

When the document a window shows is deleted in another window or tab, that window keeps its text and shows
**This document was deleted in another window. Its text is still here.** with **Keep as new document** (saves
the text and title here as a new document this window edits) and **Close** (opens the most recent other
document, or a new one); typing or pasting into its text or title keeps it as a new document and applies the
keys. It never tries to take over the deleted document. Delete warns when the document is also open in another
host window.

If a window loses ownership while unsaved, it keeps text/title/history in memory and asks before discarding on
switch. Without Web Locks every document is read-only.

The in-page **Split editor** from [#159](https://github.com/vchernoy/typebridge/issues/159) was **removed** in
[#175](https://github.com/vchernoy/typebridge/issues/175) step 10. Multiple document views use movable
**editor windows** (iframe instances) with tab-style editing and free/stacked layout — see [ADR
175](adr/175-editor-windows.md). The app opens at `/` as the multi-window host (`/host.html` redirects there;
the single editor is `/editor.html`).

**First visit (#390):** a browser with no saved documents that has not seen it before gets a **Write documents
that calculate** dialog over the host, with a working example (a phone-plan comparison) running in the
storage-free embed reader. **Make my copy** saves the example as a Markdown document and opens it in the main
window in Preview; **Start with a blank document** (or Escape, also from inside the example) closes it on an
empty Markdown document, so a calculator typed there has a Preview
([#764](https://github.com/vchernoy/typebridge/issues/764)). Nothing is saved until something is typed, and a
reload of that tab before then starts with an empty Markdown document again. Either choice is remembered as a
preference (`typebridge.welcomeSeen.v1`, kept by Clear local data); looking at the example writes nothing, and
visitors who already have documents never see it. A browser the welcome confirms as new also starts in
**Latin** (transliteration off) unless a Latin/Кириллица choice is already saved; existing users, who have no
saved choice, keep Кириллица.

It supports multiple editor windows (New window, drag title bar, resize, tile, close with unsaved prompt).
Each host window shell is a named region (`role="region"`) labeled with the document title; the active shell
uses `aria-current`.

**F6** cycles focus to the next window’s editor in the order the windows were opened (**Shift+F6** goes back;
both also work from the update notice) (raises z-order in free layout; works when windows are stacked; under
host Focus it maximizes the next window while keeping the prior free/stacked geometry for exit; works from the
host title field as well as the editor). F6 is ignored while a confirmation dialog is open so the modal trap
stays intact. Cycling into a window that shows the same document hands editing to it (focus decides editing).
The host claims F6 for window cycling, so it does not reach the browser’s own region cycle. The embedded
keyboard-shortcuts sheet lists F6 / Shift+F6 as Next / previous editor window.

**Layout** in Settings chooses Auto, Free windows, or Stacked: Auto uses free windows on a fine-pointer/hover
desktop and stacked full-width windows on a phone-sized or coarse-pointer viewport; Stacked keeps a height
grip per window.

Focus mode on the host maximizes the active window and restores the prior free/stacked layout on exit. Host
Focus takes two lines: the window title bar carries the TypeBridge name, the document title with ✎, the shared
**Latin / Кириллица** switch and an icon-only ⚙ Settings (the host toolbar, move grip and × are hidden; on
narrow screens the name and shortcut hint drop out), and the window shows one row with ▾, the save state and
**Exit ⛶ (Esc)** (Exit ⛶ on narrow screens). Settings stays available in host Focus.

Windows have no text-box resize corner; the window edges size the text. Verification packaging and honest
device/AT limits for the windows work live under [evidence/175](evidence/175/README.md).

The single editor page `/editor.html` still offers **Open in another window** for the W2 `mode=view`
comparison popup; embedded host windows hide that control because the host already manages windows.
Cross-window Edit here (#164) stays paused; same-tab focus handoff replaces that protocol for the new windows
goal.

Opening the Documents menu focuses the search box (#175 step 8). The list
([#459](https://github.com/vchernoy/typebridge/issues/459)) is a listbox (`role="listbox"` named Documents) of
two-line rows, about eight visible before it scrolls: the name in bold on line 1 (cut with an ellipsis), then
a muted text preview and the edit time on the right.

A Markdown document’s preview is its text without markers: headings, emphasis, links and table cells show
their words, links written as an address show that address, live values and controls show “…”, and code, block
math, footnotes and `::` directive lines are left out (a document of only code shows its source); plain text
is shown as written, and search always looks in the raw text. Edit times use one style: Just now, 5 min ago,
14 h ago, 1 day ago / 3 days ago, then a short date such as Nov 9 (with the year only for another year).

The open document has an accent bar and `aria-current`; small badges show **Unsaved**, **Private · Not saved**
and **Open in another window** (another host window shows it). A document still carrying a default name
(`Untitled document`, `Untitled document N`) is listed under its first Markdown heading (or, without one, its
first line of text, skipping code, comments and markup lines, so a `Title` over `===` gives “Title”), shown
without markers like the preview, or its first non-empty line for plain text, until it is renamed; this is
display only, so the title field and stored title keep the default name.

Each row’s accessible name carries its name, badges, preview and edit time. Typing in search filters by title,
shown name or body and highlights the first match; ↓ or Enter in search moves into the list.

In the list ↑/↓/Home/End move the highlight without opening anything; typing letters moves it to the next row
whose shown name starts with them (any script and case, wrapping around; the same letter again steps on, and a
one-second pause or an arrow key starts a new word); Enter or Space opens the highlighted document, closes the
menu and continues in its text (Space is a letter while a name is being typed); a click opens a document and
closes the menu.

While the editor is starting the list is disabled (`aria-disabled`). Escape, a click outside or an action
closes the menu; Escape and actions return focus to the trigger. New documents get distinct defaults
(`Untitled document`, then `Untitled document 2`, …).

Embedded editors use tight spacing around the toolbar and status row. Preview input status and reset actions share a row when space allows. On narrow screens, messages and conflict actions wrap below the scrollable preview.

The host page has one compact top bar: the TypeBridge name, New window, Tile side by side, Tile stacked, the
shared **Latin / Кириллица** switch with its shortcut (one switch for every window; the shortcut in any window
flips it) and Settings. The bar stays on one line: when it would wrap it first drops the shortcut hint, then
shows New window, both Tile buttons and Settings as icon buttons (their names stay for assistive tech).

Free windows show a small grip in the bottom-right corner; every edge and corner resizes. Stacked windows hide
the ☰ move grip (they do not move); it stays a keyboard stop for Ctrl/⌘+Shift+Up/Down height resize and shows
while focused.

Each window is flat (no inner card): its title bar, then one row with ▾, the save state, the editing tools and
a Focus icon (the tools move to a second line in narrow windows), then the text, which fills the window.
Windows do not repeat the mode switch, the About link (it lives in Settings → About your documents), the
visible “Your text” label (still the editor’s accessible name) or the transliteration status, and a mode
change is announced only in the window where it was made.

On the host page the window title bar shows the document title as a text field for rename in place, with a ✎
**Rename document** button beside it; embedded editors hide the in-frame title field.

**Documents → Rename…** focuses the title (the window's title bar on the host page) with the name selected.
Documents are browser-local; code, storage identifiers and the export format retain their `draft` names
([#108](https://github.com/vchernoy/typebridge/issues/108)).

The editing toolbar holds Undo/Redo, To Cyrillic and To Latin (convert selected text), Find and Copy. The common title area has **Share document**, also available in Preview, comparison and Focus. The editing toolbar ends with **⋯ Editing tools** (#459; it was Documents → Tools… after #351), a menu of Go to line, Clear text and Keyboard shortcuts with the same keyboard, Escape and Tab behaviour as Export…; opening Documents closes it, and Clear text’s Keep editing and the shortcut sheet return focus to ⋯. Focus mode hides the toolbar, so ⋯ moves into the Focus title bar just before Exit and moves back on leaving Focus. The shortcut sheet is a two-column list of actions and keys (with Escape and reserved-shortcut notes), using platform labels, the current typing shortcut and all fixed bindings, with a link to the existing shortcut setting, where own keys can be recorded (#69); the app's other shortcuts cannot be remapped (#643). Find/Replace values and their separate Undo/Redo histories follow the shown document; viewers keep local searches in memory only. Privacy switches leave these values visible and change only whether they are saved (#257 step 2b). Find/Replace and Go to line open on demand through buttons or Cmd/Ctrl+F and Cmd/Ctrl+G; Escape or × closes them and returns to the editor. Each Find/Replace label stays with its field. Match case and Regex are labeled checkbox chips in the find bar. Previous/Next match use ↑/↓ buttons with accessible names. The status shows the total before navigation and the current position (for example “2 of 5”) after navigation; matching rules are unchanged. See [editor behavior](EDITOR-BEHAVIOR.md) for conversion, search and history details.

A fixed 24 px indicator after the Autosave checkbox shows a checkmark for Saved and a spinner for Saving… ([#281](https://github.com/vchernoy/typebridge/issues/281)); routine saves do not shift nearby controls, and switching Autosave never moves the checkbox: the longer Not saved and Private states only use space to its right, and wrap to the next line when there is none. The title never shrinks for them; on phones (640 px and narrower) it has its own line above ▾, Autosave and the save state. Hover or keyboard focus reveals the status text; Escape dismisses it. Screen readers retain the status name, and reduced-motion mode uses a static saving arc. Not saved, Read-only and Save failed keep visible text; a private document (Autosave unchecked) shows Not saved. Routine “Saved locally” / “Saving…” announcements stay in the lower live region for assistive tech but are not shown again visually. Action feedback, conflict notices and storage/privacy warnings remain visible under the editor beside character/word/read-time counts (with singular forms) and caret position. Long titles ellipsize in the field; the full title remains in the field value and tooltip. Copying or exporting does not dismiss an unsaved warning.

## Settings and privacy

Settings opens a **non-modal side panel**, so changes can be tried in the editor while it remains open. It contains the transliteration shortcut (ready-made choices, or **Record keys…**: press the keys and they are saved; Escape cancels, and keys that type, that TypeBridge or the browser already uses, are refused with the reason) (#69, #105), the custom rules editor with **Try the rules** (a sample line converted with the rules as currently edited, before Save) and a **Reference chart** table of the saved rules (custom ones marked) ([#8](https://github.com/vchernoy/typebridge/issues/8)), **Private session** (under Saving), Tab indents, Appearance, Layout (host only) and an About your documents section with storage/history/offline information. On the multi-window **host** page (`/`) there is one Settings panel for the page; changes apply to every window immediately. Embedded editors open that host panel (including from the keyboard-shortcuts sheet). The single editor page (`/editor.html`, opened directly or as the comparison popup) keeps its own panel. A short About your documents link under the editor opens that section in one step and returns focus when closed. Closing with Escape or × returns focus. Focus mode on `/editor.html` hides this panel; host Focus keeps it.

**Autosave** is a **per-document** checkbox in the editor chrome (on by default). Unchecking it marks that document private: nothing further about its text or title is written (no IndexedDB save, change records, reload backup or emergency journal). A **Private** marker appears while the document is private. Going private switches immediately, then tries one last save of the pre-private snapshot with `private: true` so the row reopens as private; a failed last save falls back to a flag-only update and may show a longer warning. It then offers **Keep saved copy / Delete saved copy** ([#257](https://github.com/vchernoy/typebridge/issues/257)): deleting removes the saved row, change records and backups while the text stays in the window privately. Going private deletes the document's older versions with either choice, and the dialog says so (#37). Checking Autosave again clears the document flag and resumes saving when writes are allowed.

Settings → **Private session: don't save anything** is the shared browser preference (same `typebridge.autosave.v1` key as the former Settings Autosave control, inverted). When on, every document in every window is private; each window’s Autosave checkbox stays off and disabled. Prefs sync (same-tab CustomEvent and cross-tab `storage`) shares only this global session — not per-document flags. Turning the session off restores each document’s own Autosave/private flag. Unsaved private changes can be lost on reload, tab discard or closing. Browser storage is specific to this browser/device and can be cleared or evicted; export important work. See [settings lifetimes](SETTINGS-PERSISTENCE.md) for storage and recovery limits. There is no telemetry. The public build offers an optional, invite-only encrypted account (see below) and encrypted short links. Document content is uploaded only after an explicit account-save or short-link action.

**Settings → Saving → Keep document history** (on by default, #37) keeps older versions of saved documents in this browser: at most one every 30 minutes and 30 per document. Its note says that deleted text stays there until its version is dropped or deleted. Turning it off asks whether to delete the versions that are already there, when there are any.

### Account (#435, optional and invite-only)

Account encryption protects document titles and text, but does not hide all metadata. The account service sees which documents belong to an account, their stored encrypted sizes, revision numbers and server-recorded save times. It uses that metadata for access checks, storage limits, conflict detection and the document list. Stored size includes encryption overhead; it is not a plaintext character count ([#665](https://github.com/vchernoy/typebridge/issues/665)).

Builds that configure an account API and a sign-in service (`VITE_ACCOUNT_API`, `VITE_ACCOUNT_SIGN_IN`) add **Settings → Account** at the top of the panel (on the host page, and on `/editor.html` opened directly; embedded windows use the host's). The public Pages build sets both; builds without them show no Account section and load none of its code. The section says the account is optional and invite-only and that documents are encrypted in the browser with a key only the person holds. Nothing reaches the account service until **Sign in**. After sign-in: an uninvited person is told so; a new account offers **Set up encryption…**, which shows the recovery code (read-only field, **Copy code**) and stores nothing until **I saved this code** (Cancel stores nothing); a set-up account is **locked** and offers **Unlock with recovery code…** and, when one exists, **Unlock with passphrase…** and **Unlock with passkey** (a passphrase can no longer be added or changed, because it is the only method that could be guessed offline ([#448](https://github.com/vchernoy/typebridge/issues/448)); one set earlier keeps working until it is removed); a wrong code or passphrase keeps the dialog open with an alert. Once unlocked: **Lock**, **Remove passphrase…** (when one exists), **Add a passkey** / **Replace passkey…** / **Remove passkey…** (shown where the browser supports passkeys; a passkey without the WebAuthn PRF extension is refused with a message and nothing is stored; adding or replacing one first asks for the recovery code, since the page cannot copy the unlocked key ([#448](https://github.com/vchernoy/typebridge/issues/448)): the dialog says *For safety, this page cannot copy your unlocked encryption key. To set up a passkey, it needs your recovery code once.*, a wrong code keeps it open with an alert and stores nothing, and when replacing it also offers **Use current passkey instead**), **New recovery code…** (shown before it replaces the old one) and **Sign out**. The key is kept in the page's memory only, so a reload locks. The Clerk sign-in is Clerk's own session and can outlast a reload: the next **Sign in** in this browser reuses it without asking for a code, so use **Sign out** before leaving a shared device. The same builds add **Save to account** (under This document) and **Open from account…** (under Account & shared) to the ▾ Documents menu (#435, #459), one document at a time. They use the account of the page that owns Settings, so host windows share the host's. When the account is not unlocked, either one says **Sign in and unlock your account in Settings → Account first.** and opens that section. **Save to account** encrypts the shown title and text in the browser and saves them on top of the account revision this browser last saved or opened. When another device saved a newer copy, it asks **Account copy changed** (Replace account copy / Cancel; Cancel saves nothing); when the account copy was deleted, it asks **Deleted from your account** (Save again / Cancel; Cancel saves nothing and keeps the local document). A full account or an oversized document is reported and nothing is saved. **Open from account…** lists the account's documents (title, when saved, size, and storage used), newest first, and opens the chosen one as a new local document, like Import; saving that copy later continues from the revision it was opened at. **Delete…** beside each document asks **Delete “Title” from your account?** (Delete / Keep) and removes it from the account for every device ([#593](https://github.com/vchernoy/typebridge/issues/593)); documents saved on a device stay, and saving one of them from this browser asks **Deleted from your account** before it puts the account copy back. The list then opens again with the result, the new storage use and the next document focused (Cancel when it is empty). A document saved from another device meanwhile is not deleted, and one that is already gone is reported as such. Nothing is sent until one of these is chosen.

**New recovery code…** replaces the account's master key, not only the code ([#447](https://github.com/vchernoy/typebridge/issues/447)). Its dialog says that the old code stops working even with a copy of the encrypted keys, that the passkey and passphrase stop working too (add the passkey again afterwards), that other devices must unlock again with the new code, and that someone with the old code, passkey or passphrase who copied the encrypted data before may still read the documents as they were then, but nothing saved from then on. After **I saved this code**, the browser checks that the new code opens the replacement master key, wraps every account document's key again, and checks that each replacement wrapper still opens its existing encrypted title before posting. If a local check fails, it sends no rotation request. If a stored document cannot be decrypted, the status names it by the time it was saved, because its title cannot be read, and says that the old code still works ([#790](https://github.com/vchernoy/typebridge/issues/790)). The server switches them, the code and the removal of the other unlock methods in one step. If it fails, choosing it again within the hour shows the same code, since the failed attempt may have been stored. It is refused while the account has Live Share copies, whose keys the current master key opens. A page on another device that still holds the old key locks itself at its next account action and asks to unlock. Links and seen revisions survive, because this browser keeps them per account, not per key. Before confirming **Replace passkey…**, **Remove passphrase…** or **Remove passkey…**, the dialog explains that this changes what unlocks the account through the current server, but does not revoke access for someone who kept the old secret and copied encrypted keys, and that **New recovery code…** afterwards does. **Remove passphrase…** also says that a passphrase cannot be added again, and to have the recovery code at hand first or make a new one.

An unlocked account locks itself one hour after its last use on that page: unlocking, listing, opening or saving a document, or changing an unlock method ([#448](https://github.com/vchernoy/typebridge/issues/448)). Typing does not count, and there is no setting. The time is also checked whenever the key is needed and when the page wakes or is shown again, since a sleeping tab delays timers. An encryption set-up whose answer never arrived is forgotten an hour after the last attempt too; setting up again then says the account is already set up, and the saved recovery code unlocks it. A save that has started finishes; text on this device is unaffected, and the next account action asks to unlock again. **Settings → Account** then says **Locked after an hour without account use.** The person stays signed in.

The account can also return an older copy than this browser has seen, say after the account's database was restored from a backup, or if someone tampered with the server ([#446](https://github.com/vchernoy/typebridge/issues/446)). TypeBridge warns and never refuses. In **Open from account…** such a document says **Older than the copy this device saw**, or **This device deleted it from your account** when it came back after a delete here; choosing it asks **Open anyway** / Cancel, names both revisions, and Cancel returns to the list. Opening makes a new local document as usual, and this browser then stops warning about that revision. When **Save to account** finds an older copy, it asks **Account copy is older** instead of **Account copy changed**. After accepting or choosing to replace an older revision, this browser resets its higher local save links for that account document, so those copies ask before saving even if the restored revision counter catches up (#662). If link storage is blocked, the reset lasts only in the current page. Across devices, each save link also remembers the server's fingerprint of the exact stored revision, and a save names it, so a copy from a history discarded by a restore gets **Account copy changed** on any device, even after the revision number caught up; links saved before fingerprints get one at their next save (#662). A document missing from the list is not noticed, and neither is an older copy on a browser that never saw the newer one or whose local data was cleared.

## Focus mode

Focus keeps **Share document** and the **same title bar controls** above the editor: title, ▾ document menu, save state, typing switch and Exit focus ([#104](https://github.com/vchernoy/typebridge/issues/104), [#136](https://github.com/vchernoy/typebridge/pull/136)). There is no separate document picker. Rename, switch and create use the same controls and save/conflict/discard handling as Normal mode without leaving Focus. The brand, Focus button, Settings, shortcut hint and editing toolbar are hidden; **⋯ Editing tools** moves into the title bar before Exit. The editor and its history are preserved; Normal and Focus sizes are stored separately.

Escape from the editor or Cmd/Ctrl+Shift+Enter toggles Focus. The Exit button leaves it. Focus preference is restored after the selected document loads; see [settings lifetimes](SETTINGS-PERSISTENCE.md).

## Phones and resizing

At 640 px and below, the brand is visually hidden, the title/menu/save state occupy the first row, and the typing switch and icon-only Focus/Settings controls follow. In Focus mode, the switch and Exit follow the title row. The shortcut hint and toolbar separators are hidden and margins shrink. Convert buttons use shorter Cyr/Lat labels while keeping accessible names. At 400 px and below, Find and Copy use icons with their accessible names retained and 44 px targets. Aim for one editing-toolbar row at 390 px with system fonts; wider fonts or 320 px may wrap. Controls must never cause horizontal overflow. Coverage includes 320/390 px and a 24 px root font.

The editor has one custom corner grip ([#70](https://github.com/vchernoy/typebridge/issues/70)); iPhone Safari does not provide a usable native CSS resize grip. Dragging changes width and height. Keyboard users can focus the grip and use arrow keys to resize. Text selection and native editing remain available.

## Keyboard and accessibility

Escape closes one visible layer: confirmation dialog → Settings → document/More menu → Find/Go to line → Focus shortcut ([#132](https://github.com/vchernoy/typebridge/issues/132)). This also applies after focus moves into the editor. On the host page, Escape from an embedded editor closes the host Settings panel before Find/Go to line in that window. CSS-hidden panels do not intercept Escape. Composition, repeated/already-handled events and collapsed native select popups retain their ownership. Clear text, Delete document, Import, unsaved-change discard and emergency-backup discard use the same in-page confirmation dialog. Each names its action and safe alternative; the background is inert while the modal is open, Tab stays inside it, Escape takes the safe choice and focus returns after closing. Browser beforeunload warnings remain browser-managed.

Controls use semantic buttons, labels, dialogs, listbox/menu patterns and visible focus. The detailed status uses polite announcements; the compact save label does not duplicate them. Settings → Appearance offers System, Light or Dark; System follows device changes, manual choices persist in this browser and apply before the application bundle loads. Appearance also offers **Style**: Plain (default), Hand-drawn, Bold (neo-brutalism), Notebook, Chalkboard, Paper, Technical or High Contrast. A style changes the whole app — cards, buttons, fields and checkboxes (`src/styles/app-styles.css`) — together with rendered documents (ActiveMD `styles.css`); Notebook and Chalkboard bring their own paper or board in both colour schemes. It is CSS only, so controls stay native for keyboard and assistive technology; the typing-mode switch keeps its track, and under forced colors checkboxes fall back to native drawing. The choice is saved in this browser (`typebridge.style.v1`; a previous Hand-drawn checkbox carries over as Hand-drawn), applies before the bundle loads on the editor, host and shared reading pages, reaches every host window, and is not written into exported HTML or share links. The UI uses semantic color variables in `src/styles/base.css` (dark and light overrides in `src/styles/phone-themes.css`; `src/style.css` imports every stylesheet in cascade order) and has explicit forced-colors system styling. U5 preserved the existing colors. U7 makes the shared confirmation/shortcut dialog use the dark surface for readable text; further manual contrast checks are tracked in [#637](https://github.com/vchernoy/typebridge/issues/637). Aim for 44 px touch targets and preserve native selection, context menus and expected shortcuts. Automated browser checks are not real iPhone, OS input-method, screen-reader or 200% zoom verification; record those separately in [#637](https://github.com/vchernoy/typebridge/issues/637). [#105](https://github.com/vchernoy/typebridge/issues/105)'s Escape typing-mode toggle remains undecided.

## Updates

When a newer offline worker is waiting, a non-blocking New version available notice offers Reload or Not now. It never reloads automatically. Reload first saves or verifies a tab-local reload backup; if neither is available, editing stays open. Private edits are never silently written: an explicit discard/reload choice warns about losing private changes. Not now hides the notice for this tab's session. Activation failure leaves text on screen. Real browser termination and storage eviction remain outside these guarantees.

## Reset settings

Settings → Reset settings to defaults asks explicitly before resetting appearance (System, Style Plain), window layout (Auto), typing mode/shortcut, custom rules, Tab indents, Find options, Normal/Focus editor sizes and Focus preference. It does not reload the page, delete documents, change current text/history or clear Private session / per-document private flags. Partial storage failures are reported; they do not prevent other preferences from being reset.


A new private document that has never saved appears only in its window’s Documents list, marked **Private · Not saved**. It disappears on reload/close; its ID is omitted from restored host layout. Checking Autosave with Private session off saves it and starts normal metadata recording. Explicit Import remains an explicit save. Previously saved private documents continue reopening their last stored version.


**Documents → Danger zone → Clear saved data…** removes the shown saved document’s local data after a confirmation naming the saved copy, older versions, change records, backups and view metadata. Its text stays privately in the clearing window as an unsaved scratch document. Other copies show the existing deleted-elsewhere state. The action is disabled when there is no saved copy or this window cannot clear it.

**Settings → Clear local data…** removes all saved documents, their older versions, records, backups, saved window layout and search/view metadata in this browser. It is separate from **Reset settings**: settings, Private session and offline access are kept. Confirmation says the operation cannot be undone and **every open TypeBridge window and tab will start with an empty document**. Where short links are available, it also says that links made here stay online until they expire and can still be deleted, but no longer copied, in Documents → Shared by me. On success every page reloads (the host reloads all its iframes). The initiating window says **All local data was cleared**; others say **Storage was cleared in another tab**. The notice is consumed once on boot. Text, title, Find/Replace and their histories are discarded. Partial failure leaves pages open for retry. Blocked deletion stays pending, and partial erasure reports **Some local data could not be cleared** across open windows.

### Document history (#37)

**Documents → This document → History…** opens a dialog with the older versions of the shown document, newest first: when each was saved, its length, and how much longer or shorter it is than the version before it. The versions are radio buttons, so the arrow keys move between them and choose one. The newest is chosen and focused at first.

Below the list, the chosen version is compared with the text in the window as it is now, saved or not. A line says how many characters were added and removed since, and names the old title or format when it was different. Text that is only in the version is struck through; text that is only in the current document is underlined, so the marks do not depend on colour. Changed paragraphs are compared word by word, and three or more unchanged lines away from a change are folded into “12 unchanged lines”. Texts over 500,000 characters, or with thousands of changed lines, are shown without highlighting, up to their first 100,000 characters.

- **Open as new document** saves the version as a new document titled with its date, and opens it. The original keeps its text, Undo history and revision. There is no restore in place.
- **Delete history…** asks first, then deletes all versions of this document. **Keep history** returns to the dialog.
- **Close** or Escape closes the dialog, and focus returns to ▾. Closing the window with its × closes the dialog too, before the question about unsaved text.

If saving fails because browser storage is full, TypeBridge can drop one oldest version of the current document and retry once. It always keeps the newest version and leaves other documents’ history alone. If no version can be dropped or saving still fails, the existing save-failure notice and copy/export recovery remain available (#663).

Without versions the dialog says that there are none yet and, when it applies, that the document is private or history is turned off. The read-only comparison window does not offer History….

### Markdown document view (#244)

Documents → Format chooses Plain text or Markdown. Plain text is the default for new and old documents;
only the blank document started from the first-visit welcome is Markdown.
The format belongs to the document and follows ownership, Autosave/private state, recovery,
JSON export/import and the document change sequence. A private format change stays in memory.
Markdown uses ActiveMD for GFM, callouts/details, MathML math, calc bindings and pie charts.
Use `:edit{input=name}` for a numeric or single-line text field or `:slider[Accessible name]{input=name step=0.1}`
for a slider. The optional bracket label supplies an accessible name without adding prose.
Both also have standalone `::` forms, and legacy `:input[name]` remains supported.

Use `:::radio[Delivery]{input=delivery}` for native radio buttons or
`:::select[Delivery]{input=delivery}` for a dropdown. Each contains
`::option[Label]{value=number}` options under a visible group label. A text input
uses literal values such as `::option[Vanguard]{value=VOO}`. Checkbox groups
and multiple selects can also use string arrays. The calc default
must match an option and determines the value used by Reset. Controls bound to
the same input stay synchronized. See the [copyable calculators](examples/README.md), including delivery choices and a trip budget with radio travel and dropdown lodging controls.

Markdown calc supports ln, log, exp, trigonometric functions, pi and e.

The title row has a one-click **Edit | Preview** button group for Markdown, after the save state, which immediately follows Autosave, in both normal and Focus mode. Pressed state identifies the current view; Enter/Space operate either button. At 640 px and below, labelled text becomes pencil/eye icons with accessible names and 44 px touch targets. Plain documents have no switch.

**Offer to switch (#764).** When a plain-text document holds a closed ```` ```calc ```` block or an ActiveMD
directive (`:value[…]`, `::slider[…]{…}`, `:::radio[…]{…}`, …), a bar above the text asks **This looks like
Markdown. Switch and preview?** **Switch and preview** makes the document Markdown, shows Preview and moves
focus to the Preview button; **Keep plain text** closes the bar. The text itself never changes. The bar
appears after a one-second pause in typing, not during IME composition, is announced politely and never takes
focus; Shift+Tab from an unindented line reaches it. It is shown only where the format can be changed (not in
read-only windows), leaves when the text no longer qualifies, and is not shown again for a document once
answered or once its format was changed by hand.

Each window independently remembers Edit or Preview in sessionStorage (the stored reading value remains `rendered`). Preview is a reading
surface; accepted input values may persist in a separate input sidecar when policy permits, and never change the Markdown source or its text history.
Only `{{…}}` placeholders inside math and `:value[…]` bindings update when calc inputs change;
typed-in numbers stay as written, even inside an `aligned` block. Use `{{final | fixed:2}}`
for a formatted live math value matching `:value[final]{format=fixed:2}`.
Source changes refresh it after a short debounce. During a same-document refresh, the last Preview
stays visible with its controls inactive until the replacement is ready; a different document clears it
immediately. A collapsible Preview problems list links errors to
source line/column. In Markdown **Edit**, a local check after a 350 ms typing pause shows a compact expandable Problems list with error/warning counts and textual links. Clicking a positioned problem focuses the same editor and reveals its source location, without switching views. Unpositioned messages are text only. Editing, IME composition, changing documents or switching modes immediately retires old positions. A closed disclosure stays closed across checks in that window. A timed-out or unavailable check reports that it could not check the source, not that there are no problems. The panel does not mount a hidden Preview or load saved input values. Plain documents have no view switch. Rendering dependencies load through a
separate dynamic import. Shared pages honor the sender’s source/rendered view choice, without a reading toolbar. A quiet **Edit** hyperlink beside the title appears only when the sender allowed editing; it selects a guarded exact existing editor or uses the safe local-copy fallback. Existing-owner success keeps the reader open and gives window-switch guidance. An unknown result shows Check status and a separately confirmed Create new copy action; it never silently creates a duplicate. Source viewing remains in the full editor. The muted **Written with TypeBridge** footer remains below the document. Rendering failures show the source with a notice.

Inline equations share the surrounding text baseline in both the editor preview and reader. Wide inline formulas scroll within the text column.

Display math supports explicit multiline LaTeX such as `aligned`: two-column relation alignment is applied to native MathML cells in both Rendered editor and shared reading pages. Long display equations scroll horizontally within their math region; line breaks are authored, not generated automatically.

The public short-link preview title and description follow the page typing mode. A **Typing: Latin / Кириллица** button beside these fields switches it without closing Share, including when the shortcut is disabled. Shortcut and remote mode changes update the button; changes are announced inside the dialog (#635).

### Share dialog on small screens

Options that change the link come first: Include current parameters (when the document has them; the text under it says which values readers start with), then the collapsed Reader options. Where short links are available, a compact Full link / Short link choice follows (Full is the default and uploads nothing), then a short explanation for the chosen kind (where the document is kept, whether opening it needs the internet, who can read it) and only that kind's controls: the generated link and Copy link (with Try again beside it when the link could not be made), or Expires in with Create and copy ([short links](SHARING.md#short-links-425)). A collapsed **Embed on another website** disclosure with iframe code and Copy embed code ([embedding](SHARING.md#embedding)) and the collapsed Document preview come last. Reader options summarizes the selected view, title visibility and Edit a copy hint while closed; expanding reveals the existing controls without changing their defaults. Document preview starts collapsed behind a keyboard-accessible disclosure with a 44px summary target. Opening it loads the rendered preview when needed; collapsing it cancels pending rendering and destroys its live controls. The source preview is limited to four displayed lines; the document and generated link remain complete. The dialog body scrolls independently while Close stays available, and the link/Copy row wraps in narrow windows; a short link gets its own row on a phone.

When expanded, Document preview follows the selected reader view (Rendered page or Source). Rendered previews use the same local renderer as the reading page, with source fallback if loading fails. An upper-right × button named Close dismisses the dialog; Escape and focus return to the opener remain available.


Rendered reading uses compact number controls sized from their declared ranges, with sentence-sized, normal-weight input text. Math prefers Fira Math, with locally installed STIX Two Math, Cambria Math or Latin Modern Math as fallbacks. TypeBridge bundles Fira Math 0.3.4 (99,332-byte WOFF2, SIL OFL 1.1; [licence](../public/fonts/FiraMath-OFL.txt)) for devices without it. The renderer loads it from this site only when math needs it, tries local Fira Math first, and caches the asset on demand for offline use after its first online render. Fraction fences use a MathML minimum derived from their enclosed layout height, refreshed after font loading and live math changes; explicit authored size limits are preserved. Live geometry work is coalesced once per animation frame for changed formulas only (including their nested fences); font completion refreshes all formulas, and destroying a view cancels pending work. Plain documents load no math font; active-md itself remains font-free. Long display formulas scroll in their HTML wrapper, with a fading edge only where more content remains. Short formulas have no fade.

The six callout kinds have distinct theme-aware borders, tinted backgrounds and title colours; authored details keep a neutral border, while ActiveMD's own disclosures (the line chart's Show data toggle) keep the package's styling (#539). Shared-page Edit and TypeBridge attribution links use the theme accent, hover emphasis and keyboard focus outline. These presentation changes do not save reader input values or change the shared source.


## Local shared library and reader state (#322)

The [research design](adr/322-local-reader-state.md) proposes automatic local remembering,
separate reader-input sidecars, privacy/opt-out and deletion rules, and safe editable-copy
reuse. It records current API limitations and the ordered #323–#326 acceptance matrix.
The shared-library slice (#323) implements automatic remembering with an explicit opt-out;
Shared rendered inputs are persisted separately in #324 when permitted; editable-document inputs are persisted separately in #326; quiz attempts are saved in the same records since #327 (see [SHARING.md](SHARING.md#quiz-attempts-327)).


Documents → Shared with me lists received links separately from editable documents, with
a search field, read-only links labelled as opening a new tab, and named Remove buttons.
Settings and the reader's Local shared library disclosure expose “Remember shared documents
and reader inputs on this device”; shared-reader input state is separate from source. Private session overrides remembering. Saved local
items remain until removal; turning remembering back on requires explicit Remember for
the current page. Failure/full/private status is honest and never blocks reading.

Documents → Shared by me (#568), under Shared with me and only where short links are available,
lists the short links made in this browser with title and expiry, and Copy, Delete and, for a link
with a public preview, Remove preview ([details](SHARING.md#shared-by-me-568)).


Rendered editable Markdown with inputs shows a separate input-save status and Reset inputs to defaults. These controls do not modify source or its Undo/Redo. A revision conflict preserves current controls in memory and offers Load saved inputs; it does not replace values automatically. Private, unsaved and failed-storage cases remain usable with a temporary-input status. Read-only source does not make Rendered inputs read-only: permitted Rendered/comparison windows save inputs independently while another window may edit source.

The shared reading page offers Share even when Edit a copy is hidden. Its existing
Share sheet includes an explicit default-off Include current parameters control when
accepted live model state is available. Parameters are captured at opening, so preview
experimentation and later source-page edits cannot change the snapshot. Reset retains
authored-source defaults; editable-copy input initialization remains separate.

Embedded Rendered views scroll their document within the editor window and reserve
space for the local input status, Reset and Load saved controls. Focus sizing applies
only to the outer editor shell; nested rendered sections keep their own scroll bounds
so the final document content remains reachable above the input panel (#374).
Loading saved inputs returns keyboard focus from the retired Load control to Reset,
including browsers that retain focus on hidden controls; an explicit focus move to
another control while the document remounts is preserved.

**Source line decoration (#638).** The caret position reports current logical line, UTF-16 column and total lines even with no errors and the gutter off. Edit has an optional **Line numbers** checkbox beside it, off by default. It remembers the current window’s choice for session reloads, independently of other editor windows; plain text and Markdown both use logical source lines, not visual wrapped rows. Current Markdown errors (solid left marker) and warnings (dashed marker) tint the affected logical line even if numbers are off. Only visible rows are drawn; the Problems list remains the accessible navigation surface. Edits, document switches, composition and Preview retire old positions synchronously. The native textarea stays in charge of selection, wrapping, undo and scrolling. Over 200,000 UTF-16 code units or 20,000 logical lines, decoration is unavailable and the note explains why; normal editing, caret status and diagnostic links still work.

Shared reading pages identify themselves above the author content as **Shared document · TypeBridge**, explain that the link’s author provides the content, and advise against entering passwords or payment details. This app-owned attribution remains visible when a sender hides the document heading and on source, unsupported-format and error views (#674). Authors can still label a supported text box “Password”; it stays an ordinary text box below the attribution (tested in #677). The embed frame shows a compact **Embedded document · TypeBridge** attribution the same way, except in the frame of TypeBridge's own first-visit welcome example; any other parent, same-origin TypeBridge pages included, keeps it (#677, #755). The title and its sentence are separate elements, so screen readers do not run them together. It is anti-impersonation hardening, not a claim that Google Safe Browsing has cleared the site.

After Keep/Cancel in an account-document question, Open from account returns only when it would not cover another pending confirmation (including Close without saving?). Otherwise that confirmation keeps focus and the current text is preserved (#666).

### Plain editor corners

Browsers supporting CSS `superellipse(1.5)` use it for the main editor panel, editing actions and text area. The longer curves keep roughly the same diagonal inset as the circular 16, 8 and 10 px fallbacks. Changing the document style restores its own outlines. Switches and the segmented view picker keep their shapes.

Plain secondary actions and fields use the same smooth corners as the toolbar where supported. The Edit/Preview frame owns its corners. Its inner segments stay flush, and the typing switch retains a pill track.

Density is independent of style and colour scheme. Comfortable uses the default spacing. Compact reduces gaps and panel padding while keeping the typing controls and touch targets intact. The choice uses `typebridge.density.v1`, follows the appearance sync and reset path, and stays out of shared links. Hand-drawn uses local [Caveat 600](../public/fonts/Caveat-OFL.txt) for Latin and Cyrillic accents. Paper, Technical and High Contrast follow the colour scheme. The optional stylesheet is `@vchernoy/active-runtime/styles.css` (ActiveMD 0.46.0).
