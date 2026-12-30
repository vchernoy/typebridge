# Settings and session state

TypeBridge stores everything locally in the browser profile. Browser privacy settings, session restore, storage clearing and eviction can change lifetime. Document text is sent to a TypeBridge server only when the person makes a short link ([encrypted](SHARING.md#short-links-425); an optional public preview title and description are stored as plain text) or saves to the [optional account](UI.md#account-435-optional-and-invite-only) (encrypted). Copy, Export, full links and the share sheet can also take text out of the browser, when the person uses them.

| Control or state | Storage | Lifetime and tab behavior |
| --- | --- | --- |
| Transliteration on/off | localStorage | Restored on reload, restart and new tabs; each tab writes only this preference. Already-open tabs retain their own current choice. |
| Transliteration shortcut | localStorage | Restored on reload, restart and new tabs. Default is ⌘E on Apple devices and Ctrl+Shift+Space elsewhere (#105); existing `default` choices automatically use this binding, including Reset. Saved F7/F8/F9 choices retain Cmd+Shift on macOS and Ctrl+Shift elsewhere; Disabled remains disabled. Recorded keys are saved as `custom:` and the exact keys, for example `custom:Shift+Meta+KeyJ`; an unusable value falls back to the default. A window's title bar follows the same choice as its text. |
| Saved mapping overrides | localStorage | Restored on reload, restart and new tabs. Unsaved edits in the mapping form are transient. |
| Tab indents | localStorage | Restored on reload, restart and new tabs. |
| Private session | localStorage (`typebridge.autosave.v1`; on = session off / may save, off = private session on) | Restored on reload, restart and new tabs. Same-tab windows sync via prefs CustomEvent; other top-level tabs re-read on the `storage` event and run the session last-save / checkbox path when the preference changes. When on, every document is private: nothing about body, title, Find or Replace is written (no IndexedDB record update for body/history, no reload backup and no emergency copy). A title alone is treated as sensitive, so it is not saved separately either. Settings (transliteration, rules, search options, Focus mode, shortcut) stay persistent regardless. iPhone/Safari and similar browsers can discard a background tab and reload it without `beforeunload`, so the leave-page warning never appears; unsaved text and title are then lost. |
| Per-document private / Autosave | IndexedDB document flag (`private?: boolean`) | Checked Autosave means the document may save; unchecked marks that document private. Survives reload with the document row. Going private offers Keep saved copy / Delete saved copy for a saved document (#257 follow-up); Delete removes the row, change records, and journal/reload backups while the document stays private in memory. While Private session is on, the checkbox stays off and disabled. |
| Match case and Regex | Separate localStorage keys | Restored on reload, restart and new tabs; an already-open tab retains its current values. Each preference is written independently. |
| Find and Replace text/history | Document fields in IndexedDB; gated document change log, journal and reload backup | Restored with that document, including across tabs/restarts. Each field has its own Undo/Redo history. Private edits stay in memory; toggling privacy leaves fields/history visible. Viewers/non-owners keep their own search only in memory. Legacy independent query/replacement sessionStorage keys are removed. |
| Line numbers | sessionStorage, per editor window | Off by default; the optional source gutter choice survives a reload in that window. Other windows keep their own choice. No source or diagnostic content is stored. |
| Current document selection | sessionStorage hint | Restored in the same tab where available. Duplicate tabs may inherit the hint. |
| Documents and undo/redo history | IndexedDB | Committed documents and history survive reload and browser restart subject to browser storage. Revision checks prevent stale writes; conflicts create copies. |
| Document history (older versions, #37) | IndexedDB (`versions`) | Title, text and format of the row a save replaced: at most one version per 30 minutes, thinned to the newest 10 and the last of each earlier day, at most 30 and about 5 MB per document. Deleted with the document, by Delete saved copy, Clear saved data, Clear local data, and when the document becomes private. Never in links, exports, backups or the account. |
| Keep document history | localStorage (`typebridge.keepHistory.v1`) | On by default. Off stops new versions in every tab and offers to delete the existing ones. When it cannot be read, no versions are kept. Reset settings and Clear local data keep the choice, like Private session. |
| Emergency recovery | temporary localStorage journal and sessionStorage reload snapshot | Only while writes are allowed (`mayWrite` / not `privateNow`); see architecture for recovery, limitations and conflict handling. |
| Focus mode | localStorage | On/off is restored on reload, new tabs and browser restart. Restoring Focus mode focuses the editor after its document loads and preserves the saved Normal-mode dimensions. Existing tabs keep their current layout. Blocked storage falls back to Normal mode without a warning. |
| Settings panel open or closed | in memory | The Settings button opens one side panel with the transliteration shortcut and rules, Private session, Tab indents and related controls ([#123](https://github.com/vchernoy/typebridge/issues/123), [#257](https://github.com/vchernoy/typebridge/issues/257)). Per-document Autosave lives in the editor chrome, not Settings. The panel is closed again after reload, and hidden in Focus mode on `/editor.html`. |
| Editor resize | localStorage | Resize by dragging the grip drawn on the editor's bottom-right corner, or Tab to it (it is a button named "Resize editor") and use the arrow keys. It stays on the editor's corner as the editor changes size, in Normal and Focus mode, and the editor can shrink to 160 × 96 px ([#70](https://github.com/vchernoy/typebridge/issues/70)). The grip is meant for iPhone Safari, which never shows a native grip (not yet verified on a physical device); its touch target extends below the editor so that inside it covers only the bottom padding, not text; Normal and Focus mode each have their own saved size (`typebridge.editor.size.v1` and `typebridge.editor.focusSize.v1`), restored on reload, restart and new tabs whenever the page is in that mode, subject to responsive min/max constraints; resizing in one mode never changes the other's ([#120](https://github.com/vchernoy/typebridge/issues/120)). Resizing behaves the same in Focus mode (the corner follows the pointer although the editor is centered, the width may exceed Focus mode's default 900 px, same minimums). Without a saved Focus size, Focus mode uses its default layout. The drawn grip replaces native textarea resizing on the main editor. |
| Appearance | localStorage | System (default), Light or Dark. System follows OS changes; a manual choice survives reload in this browser. Existing tabs keep their selection. Blocked storage keeps the current page choice but may lose it on reload; failures are reported separately from document saves. Reset settings restores System. |
| Editor selection, caret and scroll | sessionStorage, per document | Restored after the document loads in the same tab, including when switching documents. Startup restores the position once after enabling the editor and applying Focus layout. Offsets clamp to current text and Unicode code-point boundaries; scroll clamps to the current layout. Independent new tabs start at the beginning; duplicated tabs/session restore may inherit a copy. Blocked or corrupt metadata is ignored. Event-driven writes are debounced by 250 ms; document-switch saves and pagehide and hidden-page events flush immediately. Restoration first flushes any captured outgoing position. The position helper does not register beforeunload; unsaved-document warnings remain managed separately. Abrupt termination can lose the latest position metadata. After a successful document deletion its position key is removed and later events cannot recreate it. Successful startup lists and complete list refreshes prune obsolete keys in this window/view namespace while keeping the current unsaved document. This stores offsets only, never text or Undo history. |
| Offer to switch plain text to Markdown, answered (#764) | localStorage (`typebridge.markdownOffer.v1`) | The ids of the last 200 documents whose offer was answered, so each is asked about once. Ids only. A private document's answer stays in memory. Removed by Clear local data. |
| Blank document from the welcome (#764) | sessionStorage (`typebridge.welcomeBlank.v1`) | Set for a tab that begins with the first-visit welcome: while nothing is saved, its main window starts an empty Markdown document. Removed by Clear local data. |
| Short links made in this browser | localStorage (`typebridge.shortLinks.v1`) | Listed in Documents → Shared by me until they expire or are deleted: id, delete token and times and, unless the document is private or Private session is on, the whole link with its key, the titles and the document id ([details](SHARING.md#shared-by-me-568)). Never the text. Reset settings keeps them. Clear local data, and Clear saved data for its document, remove the link, titles and document id and leave the rest, so Delete still works. |
| Short link a tab opened | sessionStorage (`typebridge.openedShortLink.v1`) | Offered first in that tab's Share ([details](SHARING.md#re-sharing-a-page-opened-from-a-short-link)); removed by Clear local data. |
| Short-link owner key | localStorage (`typebridge.shortLinkOwnerKey.v1`) | Only if the site owner saves one in Settings; kept until removed there, also through Reset settings, Clear local data and Clear saved data. |
| Page scroll, Find match selection, imported file picker | in memory/browser managed | Not promised across reload. Undo/redo history is part of the committed document. |

Storage access can be blocked or exhausted. The editor remains usable, and a Find settings warning indicates when state cannot be saved or restored. If the transliteration or Private session preference cannot be saved, a separate warning beside the save status names it; a later successful document save does not clear it, and it clears only when that preference is saved. Search fields continue to work for the current page even when storage fails. Browser-provided form restoration is not treated as persistent configuration.


## Account document links and revisions seen (#435, #446)

Only when accounts are configured: after Documents → Save to account or Open from account…,
`typebridge.accountLinks.v1` (localStorage) records, per account key, which account document a
local document is and the revision this browser last saved or opened. It holds ids and
revision numbers, never titles or text. A save writes on top of that revision, so a newer
save from another device is offered as a choice. Deleting an account document in this browser
marks the links to it, so the next save asks before it puts the document back (#593). Clear local data removes it; when it is
missing or unreadable, the next save from an older revision is reported as a conflict. If it cannot be written (storage full or blocked), links are kept for the page until it closes.

`typebridge.accountSeen.v1` keeps, per account key and account document, the newest revision this
browser has listed, opened or saved, and whether it deleted the document ([#446](https://github.com/vchernoy/typebridge/issues/446)). It also holds only
ids and numbers. It serves to warn when the account returns an older copy, or one deleted here; opening that copy
anyway, or replacing it, moves the mark to it. Clear local data removes it, and then there is nothing to compare
with until the documents are seen again. If it cannot be written, the marks last until the page closes.

## Received links (#323)

The default-on rememberShared preference (`typebridge.rememberShared.v1`) is a separate
localStorage privacy choice. It survives Reset settings and Clear local data, like Private
session; either gate can prevent automatic remembering. Reader content writes require
successful reads of both preferences, rather than the editor helper's cached fallback.
Changing a gate off cancels pending remembering and retains existing saved items until
explicit removal. Turning it on does not retroactively save the open reader; use Remember.

Received payloads live in sharedItems in the existing IndexedDB database, bounded to 100
items / 10 MiB with no automatic eviction. They survive reload/restart subject to ordinary
browser storage loss and do not enter draft source/history/recovery. Removing an item
removes its sidecar and invalidates pending remembers; global clear deletes these stores
and suppresses automatic re-remembering of old reader URLs on the resulting reload.
Reader input values and quiz attempts are saved separately when permitted ([#324](SHARING.md#shared-reader-inputs-324), [#327](SHARING.md#quiz-attempts-327)).

Removal and global Clear local data publish a content-free localStorage cancellation
token before their write transaction or database deletion. Readers capture it before initial decoding (and explicit Remember captures a
fresh token); validation/open/hash delays cannot adopt a later removal as their baseline.
The transactional epoch still orders removals against final writes. An unreadable token
denies remembering; an unwritable token refuses removal/erasure with an error. The marker contains
no document identity or content and may survive content erasure.

## Moving from the old address (#426)

TypeBridge moved from `typebridge.vchernoy.xyz` to `typebridge.net`. Browsers keep IndexedDB and
`localStorage` per address, so documents saved on the old address are invisible to the new one.

- The old address is served by `vchernoy/typebridge-redirect`. Share links (`#doc=…`) and
  `read`/`embed` pages forward at once with the same path, query and fragment; so does any visit
  in a browser that used the direct move while it existed (`typebridge.movedTo.v1` on the old
  address).
- Other visits load `https://typebridge.net/migration/source.js` (built by
  `scripts/build-migration-source.mjs` from `src/migration/source.ts`, one classic script, not
  precached). It reads the old address's documents (with their change-log tail), received links
  and the settings listed in `MOVED_SETTINGS`, and offers **Download a backup** or continuing.
  Emergency backups (recovery journals) and this tab's reload backups (sessionStorage) that no
  stored document already matches go into the file as "(recovered)" copies. With nothing saved it
  just forwards. When the database cannot be read, the page says so and offers **Try again**,
  with a backup of whatever could be read. Nothing is uploaded and nothing is removed there, so
  the page offers the backup again on the next visit.
- The backup file (`typebridge-backup-YYYY-MM-DD.json`) is restored on `typebridge.net/migrate.html`,
  the only way in: the page listens to no other page or address ([#449](https://github.com/vchernoy/typebridge/issues/449)).
  Older backup files stay valid. Data is validated again (`parseMoveData`), documents are added as
  new documents (identical ones are skipped), settings only fill keys not set here, and received
  links go through the usual remember path, so "don't remember" applies. Saved numeric input values
  (the `editable:`/`shared:` reader-state sidecars) come with their document or link, except for
  private documents; two copies that differ only in those values stay two documents. Anything that
  could not be saved (a full received-link library, failing storage) is reported, and the same file
  can be chosen again.
