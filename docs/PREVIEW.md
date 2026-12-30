# Preview builds and production deployment

Pull requests run quality checks and Playwright in Chromium, Firefox and WebKit. They do not publish a preview or change production. To preview a branch locally, run `npm ci`, `npm run build`, and `npm run preview`, then open the URL it prints.

The historical PR #16 artifact-only workflow has been retired. A general hosted PR preview remains future work; do not use the production Pages environment for a PR-only artifact that could replace the live site. Any separate preview host needs a concrete design, permissions and cleanup policy first.

## Pages release gate

Pushes to main and manual dispatch on main run the reusable CI workflow (`ci.yml`) for the same event revision, without its browser jobs. It must pass lint, format check, typecheck, unit tests and the production build. Its quality job uploads that production build as the Pages artifact, and deploy depends on the checks job, so a failed, cancelled or skipped check prevents deployment and the deployed `dist` is the one the checks built. The quality job has a 15-minute timeout, so a hung check cannot hold the Pages concurrency lock for long. Manual dispatch from another branch is skipped; deploy also checks the branch itself.

The Playwright browser jobs run for every push to main in CI's own run, in parallel with the release and outside the Pages concurrency lock. They no longer hold deployment back: a revision that breaks only in a browser can go live, and its failing CI run (with the usual GitHub failure email) is the signal to fix or revert it (see Rollback). Pull requests still run all browser jobs before merge, so this mainly covers changes merged before their checks finished. Each engine's full suite is split with Playwright `--shard` into parallel jobs (#705): `e2e chromium (1/2, 2/2)`, `e2e firefox (1/3–3/3)` and `e2e webkit (1/3–3/3)`. Sharding partitions the cases exactly once, so every test still runs in every engine with the same retries and test timeouts. The required checks keep their names: `browser (chromium)`, `browser (firefox)` and `browser (webkit)` are small gate jobs that pass only when every shard of that engine passed for the head; a failed, cancelled or skipped shard fails the gate. Each shard job has a 35-minute timeout and its Playwright step a 30-minute timeout. The Playwright jobs build the same commit from the same lockfile.

The Playwright shard jobs run inside the official `mcr.microsoft.com/playwright` container whose tag matches the locked `@playwright/test` version (#168), so browsers and their system libraries are preinstalled instead of downloaded with `playwright install --with-deps` on every run. A check step fails with a clear message if the dependency and the image tag drift apart; update both together. The traces of failed attempts, including those of tests that then passed on retry, are uploaded as a `playwright-traces-<browser>-<shard>of<total>-<attempt>` artifact for seven days; a run without failed attempts uploads nothing.

CI also runs on `push: main`, for the browser jobs above; its quality job repeats the gate's checks for that revision. Pull requests and manual dispatch run CI directly.

CI and Standalone cancel older runs of the same pull request when a newer head starts. Their concurrency groups are separate by workflow. Non-PR runs use their own run ID and are not cancelled by this policy, including the reusable Pages quality gate; Pages keeps its separate deployment concurrency.

Permissions remain read-only except for the deploy job's Pages write and OIDC token. Existing Pages concurrency and environment protections are retained. A workflow PR cannot prove the production gate by publishing: review the job graph, validate with actionlint, and observe the first authorized main deployment after merge.

## Rollback

To undo a bad release, revert the offending commit on `main` (a normal revert PR, or a direct revert by the maintainer). The Pages gate rebuilds and checks the reverted revision and deploys it like any other. Open tabs then get the usual update notice; nothing is deleted from browser storage. Documents saved by the newer version stay readable as long as the storage format did not change; a storage upgrade needs its own rollback plan before it ships.

## Manual browser checks

Run on iPhone Safari and iPhone Chrome (both use WebKit on iOS), plus desktop Chrome, Firefox and Safari. Record browser/OS version, keyboard/language, steps and expected versus actual results in the pull request or issue being tested. Do not enter sensitive text in a public deployment.

- Type `privet`, `shchuka`, `yozh`; check the output and caret, then type in the middle of existing text.
- Select a range and replace it; use Backspace and Delete around Cyrillic, punctuation and emoji.
- Toggle transliteration mid-edit; paste Latin/Cyrillic/emoji, cut a selection and verify content and selection.
- Undo and redo typing, replacement, deletion, paste, cut and clear using keyboard shortcuts and native menu/gestures. Check for lost or duplicated text and restored selection.
- Reload, go offline and reopen, and check that documents and storage-failure warnings behave as documented.
- On iPhone, use the real software keyboard with predictive text and autocorrect on and off; try selection handles and undo gesture. Test an IME composition commit and cancellation if available.
- On desktop, try native context menus and real IME composition; record any failures or event sequences.

Playwright mobile viewport/touch emulation, Linux WebKit and synthetic IME/input events are not real mobile keyboard or IME tests. No real-device verification is claimed.

## UI screenshot evidence

Visual PRs can include `<!-- visual-evidence -->` in the PR description. A separate `visual-evidence` job (outside the container, Chromium only) then builds the exact base revision and captures before/after PNGs at 390 and 1400 px in light and dark appearance, using a synthetic document with Documents, Find, Settings and confirmation dialogs in separate screenshots. The `ui-before-after-<PR>` Actions artifact includes the screenshots and commit provenance and is retained for seven days. This is review evidence, not a hosted PR preview or physical-device verification. PRs that promise no visual change can also include `<!-- visual-identical -->`; Playwright then compares decoded pixels against the captured base, allowing zero changed pixels with its normal anti-aliasing treatment. Encoded PNG differences alone do not fail the gate. Other browser jobs still gate merging.
