# Editor navigation

Incremental keyboard navigation for long documents ([#60](https://github.com/vchernoy/typebridge/issues/60)). This document covers what is implemented; later slices (line edits, selection-to-search, OS word navigation) will extend it.

## Go to line

- **Go to line** accepts `line` or `line:column` / `line,column` (1-based). Invalid input leaves the caret unchanged and shows guidance in the go-to status.
- Out-of-range lines clamp to the last line; columns clamp to the end of that line (after the last character).
- Line breaks are `\n`, `\r\n` or lone `\r`. Columns use the textarea’s UTF-16 offsets (the same units as `selectionStart`), so a single emoji may span two columns. If the requested column would place the caret in the middle of a surrogate pair, the caret snaps forward to the next code-point boundary and the status reports the resulting column.
- **Go** or Enter in the field moves a collapsed caret, focuses the editor and reveals the target line with the same scroll helper as Find and Undo. The document text and Undo history are not changed.
- The go-to bar opens on demand from the **Go to line** toolbar button or **Cmd/Ctrl+G**; Escape or its × closes it and returns to the editor ([#123](https://github.com/vchernoy/typebridge/issues/123)).
- **Cmd/Ctrl+G** opens and focuses the go-to field (and leaves Focus mode if needed so the chrome is visible). The shortcut may also be claimed by the browser’s own Find UI on some platforms.

## Caret position

The footer shows `Ln N, Col M · K lines` for the current caret (selection start). It updates on typing, caret moves, Find, Go to line and Undo/Redo reveal. It is visible in Focus mode.

## Shortcut map (navigation)

| Action | Shortcut |
| --- | --- |
| Find | Cmd/Ctrl+F |
| Go to line | Cmd/Ctrl+G |
| Focus mode | Esc (see editor behavior) or Cmd/Ctrl+Shift+Enter |

Avoid colliding with transliteration (⌘E on Apple devices, Ctrl+Shift+Space elsewhere, or the keys chosen in Settings) and conversion (Cmd/Ctrl+Shift+L / K).

⌘E replaced Ctrl+Shift+Space on Apple devices (#105), which macOS or another app often keeps for itself. Browsers there use ⌘E for "Use Selection for Find". Checked with real key presses on macOS 15 (December 2026): Safari 27.2, Chrome 159 and Firefox 162 all deliver ⌘E to the page first and skip their own action when the page handles it. Elsewhere the default stays Ctrl+Shift+Space, because Chrome uses Ctrl+E for its address-bar search. Another app or the system can still take any shortcut; Settings → **Record keys…** sets others, and the on-screen switch always works.
