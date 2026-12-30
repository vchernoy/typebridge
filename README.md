# TypeBridge

TypeBridge is an open-source, local-first browser editor for writing and sharing
interactive Markdown documents. Combine prose and LaTeX with live calculations,
sliders, radio buttons, and dropdowns. Share a rendered link so readers can change
inputs and see the results update in their browser. Try a [copyable calculator](docs/examples/README.md).

TypeBridge also supports plain text and optional Russian transliteration. Type
`privet` to get `привет`. No analytics. Text leaves the browser only when you choose to: an encrypted short link, or the optional, invite-only encrypted account. If you enable a short-link title preview, its title, description and card image are public and stored unencrypted ([sharing](docs/SHARING.md#link-previews)). MIT licensed.
See [LICENSE](LICENSE).

## Current capabilities

Implemented on `main`: live transliteration and literal input; selected-text conversion in both directions; custom mapping rules with JSON import/export; Find & Replace with optional regex; Undo/Redo saved with documents; document creation, naming and deletion; TXT/Markdown/JSON backup and import; Interactive HTML export; Focus Mode; resizing; word/character counts and saved System/Light/Dark appearance.

Documents and history use IndexedDB. Find/Replace strings and their histories are document fields in IndexedDB, subject to the same privacy gates. Settings and custom rules use localStorage; tab selection hints and writing positions use sessionStorage. Revision checks preserve conflicting tab edits as copies. With autosave enabled, each edit is also recorded in IndexedDB as a change record, so a crash before the next full save can be recovered as a copy; a temporary emergency journal in localStorage (text and title, visible to other tabs) is written while those records cannot protect the latest edit, for example before the first save or when IndexedDB is unusable, and when leaving with unsaved text while saving is allowed ([architecture](docs/ARCHITECTURE.md), #37). Older versions of saved documents, at most one every 30 minutes, are kept in IndexedDB too and shown in Documents → History…; Settings → Saving can turn that off. On pagehide or beforeunload the tab attempts a reload snapshot in its sessionStorage (text, title and Undo history). These copies are cleared once the edit is saved; clearing IndexedDB alone does not remove them. These are browser-local copies, subject to quota, eviction and browser lifecycle limits: export important work. See [architecture](docs/ARCHITECTURE.md) and [settings lifetimes](docs/SETTINGS-PERSISTENCE.md).

After a successful online service-worker installation, the production build can reopen offline on the same origin and browser profile. Offline support does not guarantee storage durability. A new independent tab currently opens the latest saved document; reload uses the tab's selected document when available. Older blank-tab requirements are historical, not the current behavior.

GitHub Pages deployment is enabled for main. Successful Actions deployment is not proof of every production interaction; record browser/device checks separately. PRs are not automatically hosted previews. See [preview and deployment notes](docs/PREVIEW.md).

## Active Markdown and calculators

TypeBridge bundles the ActiveMD versions pinned in [package.json](package.json), including readable
`:edit{input=price}` and `:slider[Quantity]{input=quantity step=1}` controls,
native numeric radio groups and dropdowns. Use named Calc constants in defaults, ranges,
choice values and numeric control attributes. Quote attribute expressions with spaces. Existing `:input[name]` syntax remains
supported, and `:value[total]` remains an output. See the [copyable calculators](docs/examples/README.md)
for synchronized radio/select/numeric controls and a trip budget in editor Preview or shared pages.
Quizzes work too: each `:::question` group closed by `::quiz-submit[Check]` gets one button,
**Start → Check → Retake**. Its questions stay hidden until Start, and each attempt keeps the values it
started with even if the calculator around it changes. It shows per-question feedback and a score (see the [quick quiz](docs/examples/quick-quiz.md)). Answers are
not shown on the page, but they are in the document's source, which a shared link carries and Edit a
copy opens: use quizzes for self-checks, not secure tests. A group closed with
`::quiz-submit[Check]{seed=name}` gets a fresh random variant (`rand`/`randInt` values and choice
order) each time it starts and on every Retake. Started and checked attempts are remembered on this device
with the document's inputs (not in Private session or private documents) and come back unchanged after a
reload; editing a quiz starts it over. Share with current parameters can include them ([details](docs/SHARING.md#quiz-attempts-327)).

Calc owns defaults. Edit/slider bracket names are accessible-only; radio/select
labels are visible. Accepted input state saves separately from source when policy
permits. Reset uses authored defaults; Share includes current accepted parameters
only when explicitly selected.

## Workspace

The top bar holds the editable document title with its per-document Autosave checkbox, ▾ Documents menu, compact save state, Edit/Preview, Share, Latin/Кириллица typing switch, Focus and Settings. The editing toolbar offers Undo/Redo, selected-text conversion, Find and Copy; its ⋯ menu contains Go to line, Clear text and Keyboard shortcuts. Find/Replace and Go to line open on demand. Settings groups the account and short links (where the build configures them), the shortcut, mapping rules, Saving (Private session), Editor, Appearance, Layout (main page) and Defaults.

Focus mode keeps the same title, document menu, save state and typing switch above the editor, plus Exit focus. On phones controls wrap to fit; larger text may need extra rows. The detailed status line under the editor retains storage and conflict warnings. See the [current UI](docs/UI.md).

## Development

Use Node.js 22.13+ in the Node 22 line, or Node 24+, and npm. Run `npm ci`, then `npm run dev` and open the URL Vite prints.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the issue, review and merge workflow. Before a PR, run `npm run lint`, `npm run format:check` (run `npm run format` to fix HTML/CSS formatting), `npm run typecheck`, `npm run test:unit`, and `npm run build`. Install browsers with `npx playwright install chromium firefox webkit` (Linux may need `--with-deps`), then run `npm run test:e2e`. Playwright tests the production build at the site root `/` in Chromium, Firefox and WebKit. See [editor behavior and manual test limits](docs/EDITOR-BEHAVIOR.md); Linux WebKit is not real Safari/iOS testing.

## Requirements and remaining work

- [Product roadmap](docs/ROADMAP.md) and [GitHub backlog](docs/BACKLOG.md)
- [Original product requirements](docs/PRD.md) and [Current UI](docs/UI.md)
- [Russian mappings](docs/RUSSIAN-MAPPING.md) and [competitor research](docs/RESEARCH.md)
- [Audit and AI handoff](https://github.com/vchernoy/typebridge/issues/71)

The PRD includes historical design intent; the UI document describes the current workspace. Dual panels, rich-text editing and broader editing commands are not implemented just because they appear there. Retained version snapshots and Documents → History… are implemented as described above. Markdown preview and portable shared links are implemented as described above. Current UX work and the audit fixes are tracked in issues; check PR merge and production verification separately.

Rendered Markdown bundles [Fira Math 0.3.4](src/view/fonts/README.md), licensed under [SIL OFL 1.1](public/fonts/FiraMath-OFL.txt). The math font loads lazily from the same origin; plain documents do not load it. The Preview Worker bundles ActiveMD's renderer and its dependencies; their licenses are published at [`/render-worker-notices.txt`](https://typebridge.net/render-worker-notices.txt).

## Standalone export prototype

Documents → Export… → **Interactive HTML** downloads a self-contained page with the
document and its live controls; see [standalone export](docs/STANDALONE-EXPORT.md).
**Copy for ActivePress** in the same menu copies a Markdown document as one block for a
lesson or site page; see [Copy for ActivePress](docs/ACTIVEPRESS.md).
