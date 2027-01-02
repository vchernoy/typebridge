# Live Share #692: isolated local acceptance preview

**Not a production feature, deployment or public preview.** This branch
uses the opt-in real application entry and the ordinary account picker;
the local Vite harness injects only a synthetic Clerk adapter. It serves the
real TypeBridge editor, owner controls, recipient/owner launchers, synthetic
Clerk sign-in dialogs, and actual Worker/D1/R2 from pinned local Workerd. The live-boot veil admits
only the ordinary account email/code confirmation backdrop during the verified
owner child’s explicit sign-in action; no ordinary editor or unrelated dialog
is exposed. Its temporary presentation marker is cleared on return or abort.
No real credentials, production URLs/data, account or infrastructure are
used. The synthetic backend disappears when the harness stops; local
browser storage does not, so use and discard a fresh disposable profile.
The shipped gate still contains literal `const localRecipientLaunch = null;`.

## Reproduce

From the isolated acceptance branch `dot/live-share-692-integrated` (not
`main`), in a fresh checkout with its pinned dependencies:

```sh
npm ci
TOOLS=$(mktemp -d)
npm install --prefix "$TOOLS" --no-save --package-lock=false miniflare@4.20260730.0
node scripts/check-live-share-local.mjs "$TOOLS"
node scripts/serve-live-share-local.mjs "$TOOLS" --check
node scripts/serve-live-share-local.mjs "$TOOLS"
```

The first check can stand still for up to 30 seconds: it counts requests against
limits per minute, and waits for the next minute if this one is nearly over.

The last command binds **127.0.0.1:4179 and 127.0.0.1:4180 only**
(strict ports, exact Hosts; optionally `--port=4190 --api-port=4191`). Do not expose a localhost tunnel or reuse
an ordinary browser profile. Open the printed `/editor.html` address in
an already installed browser. The synthetic owner has only the email
`preview@example.invalid` and code **424242**. Use only those fixture
values, generate the synthetic recovery code through the normal UI, and
keep it just for this run. This is the test Clerk adapter, not real Clerk
authentication. Independently opened owner windows still sign in and
unlock afresh. After creating or selecting an Edit working copy, the owner
controls recommend **Open owner Edit window**. Use that window, not the private
original editor, to sync with guests. The original only receives changes through
explicit **Save Back**. Connected Edit windows publish saved local edits
automatically; **Publish now** requests an immediate publication and is optional
during normal sync. The fixture uses the proposed guest head rate-limit binding
240/min, existing content/read 120/min and upload 10/min, and a freshly
provisioned synthetic restore incarnation. No production binding is changed.

`--check` starts and closes its own fresh backend and verifies transformed
HTML/module source, explicit split-origin test config, real Worker synthetic
authentication plus synthetic encrypted private/live create/read/revoke through
the separate loopback API, actual Workerd CORS and rejection of foreign origin, and the unchanged on-disk disabled gate. The fixture also moves Vite's
dev client module after the verified early scrub and checks the served
module ordering. It does **not**
execute browser UI, JavaScript in a DOM, browser popup/clipboard/IME
or real Clerk. The separate pinned workerd script tests actual encrypted
transport, SQLite D1/R2, CAS/history/storage/revocation/rate/restore/cleanup.
Ordinary editor/session integration has synthetic DOM unit tests.
The fixture's local-only CSP blocks external network: containment only,
not proof of production telemetry/referrer behavior.

In the original cloud preview environment the three Playwright executable paths were
absent, and the installed `/usr/bin/chromium` wrapper failed because
`/usr/lib/chromium/chromium` was missing. The earlier official
Playwright browser download was blocked (403); no retry, binary
substitution, or user's computer workaround was used. **The following
manual real-browser acceptance remains unverified.** Run it with an
already available supported browser; record browser/version and each
expected observation, not just a screenshot of opened windows.

## Opt-in automated browser acceptance

The approved isolated follow-up PR can run a dedicated **Live Share acceptance**
job in CI. It runs only for a pull request with head branch
`dot/live-share-692-integrated`, or a follow-up PR with the literal
`<!-- live-share-acceptance -->` marker in its body. It does not run as a
production push, Pages workflow call or deployment. It adds one runner to
the unchanged quality and three-browser matrix; no browser-download steps
are added. The regular production-build browser configuration does not
discover the acceptance file.

The dedicated job reuses the official pinned Playwright Chromium image,
installs the exact Miniflare version in a scratch prefix, runs the real
Worker integration suite and local HTTP preflight, then runs the separate
headed Chromium config in a 1920×1080 Xvfb display. Native window sizing uses
`viewport: null`, without a device descriptor or scale-factor emulation. To run the same test
locally with an already installed matching Chromium and available desktop
(or Xvfb):

```sh
export LIVE_SHARE_MINIFLARE_PREFIX="$TOOLS"
npx playwright test --config=playwright.live-share.config.ts
# Linux CI without a display:
xvfb-run --auto-servernum --server-args="-screen 0 1920x1080x24" \
  npx playwright test --config=playwright.live-share.config.ts
```

The acceptance uses the actual account dialogs with the single synthetic
Clerk adapter, real Worker/D1/R2, actual owner picker/clipboard and fresh
popup, independent browser contexts, and the existing editor, renderer,
Undo/Redo, local recovery and shared history. It sets two distinct
Chromium window bounds and checks both windows' visibility before/throughout
the automatic Edit → Rendered update (no viewer activation or manual
Publish); it explicitly places the three participating windows before the
conflict and revocation phases as well; logs the observed end-to-end latency, and checks unchanged
metadata polls do not request ciphertext again. It exercises a disconnected
editor conflicting with another independently authenticated owner editor,
recovery before adopting the latest revision, original isolation, retained
history, explicit Save Back, revocation in existing windows, old-link denial,
fresh View-only reissue, malicious View writes/owner-route probes and
scrubbed-link reload. It observes actual browser requests and disposable
storage, not intercepted test API responses. The owner working document
leaves through a real page navigation; complete request headers are drained
before closing its popup so Playwright cannot dispose a still-pending
header read. Missing headers fail the audit; diagnostics contain only
invariant categories, no capability values. The quality job also asserts
the real production-build gate is still literal null and that no preview
fixture token route/fixture email was emitted into its JavaScript assets.

This is a synthetic local test, not a production auth/CSP/security/rollout
proof. No trace, video, screenshot or HAR is retained by this dedicated
job; do not upload capability-bearing diagnostics. The acceptance is
headed Chromium only; standard Chromium, Firefox and WebKit CI still
runs, but Firefox/WebKit Live Share clipboard/popup/visibility, actual
OS IME, real account authentication/passkeys, external-origin/production
security behavior, and all operational rollout gates remain separate.
The test has no retry; failure remains visible for diagnosis. Local cloud
browser binaries were absent, so its addition has only local TypeScript,
ESLint, HTML formatter and workflow-structure validation plus focused
transpiled owner-launcher checks with DOM/account doubles until CI runs it.
A green compile or ordinary browser suite is not evidence of passing
this dedicated browser acceptance.

## Manual browser acceptance (synthetic content only)

1. **Ordinary owner and original.** Open the local editor page. Settings →
   Account → Sign in using the synthetic email/code. Set up encryption and
   keep the generated synthetic recovery code for this test. Use the
   normal editor; set Latin typing, Markdown format, title
   `Synthetic Live Share original`, and content below. Documents →
   Save to account. Confirm the original is saved. Documents → Open from
   account… → find this original and choose **Live Share…**. The actual
   owner panel appears separately, with an explicit selected original.
   No changes to the original occur when a live copy is created.

   ```markdown
   # Synthetic Live Share

   Initial text from the owner.

   ## Shared marker

   VERSION-ONE
   ```

2. **Anonymous Edit + Rendered.** In the owner panel, select Can edit →
   Create link → confirm → Copy link. Paste the full fixture link into
   two independent windows (not two tabs with one hidden). A separate
   disposable private profile is also valid for anonymous recipients.
   Before opening, verify the live route scrubs its secret fragment to
   `/editor.html?live=1` before normal editor/storage bootstrap.
   Window A selects **Open Edit — allow plaintext local recovery and
   automatic publishing**; window B selects **Open View (memory only)**.
   Switch B to Rendered/Preview with the ordinary presentation control.
   Neither recipient signs in. Both show the same title/text. B must be
   read-only and View-only initial hosts cannot promote to writable.

3. **Visible synchronization and ordinary editing.** Keep A and B
   side-by-side and confirm both report `document.visibilityState ===
   'visible'` in their consoles (do not inspect/copy keys). In A change
   VERSION-ONE to VERSION-TWO, then pause typing so the ordinary local
   saver and coalescing run. Expect B's rendered content to update after
   a successful publication and healthy ~2s poll; record actual latency.
   The latest owner check reports a newer revision. Unchanged polls
   should fetch metadata only; changed head fetches exact ciphertext.
   Undo/Redo in A remains ordinary editor behavior, not a separate editor.
   Switching A between Edit and Rendered must not erase pending edits or
   force another writable mirror. Hide B, edit in A, then show B; hidden
   windows should not continuously poll, and visible ones catch up safely.
   No promise of a 2s outbound publish under rate limits or continuous
   typing. To exercise six guest windows, open six visible windows on
   the same link (or three participants each with two windows); head
   budget 240/min admits 180 healthy requests plus margin. Content
   high-churn and upload remain deliberately capped.

4. **Independent owner working window.** In the owner panel click
   Open owner Edit window. With popups permitted only for the local
   origin, a fresh window opens at the scrubbed live route. It receives
   only a validated selection descriptor and drops its opener. Sign in
   using the synthetic dialog and unlock with the run's recovery code;
   approve explicit local recovery when opening owner Edit. Verify
   `window.opener === null` and that there is no URL key/token or
   inherited unlocked state. Open owner View independently as needed.
   Both use the same ordinary editor/renderer. Closing or locking the
   account terminates owner remote authorization, not the local text.

5. **Conflicts and recovery.** Make an unsent local text edit in A while
   temporarily offline (DevTools per-window offline may be used); make
   and publish a different change in the owner working window. Reconnect
   A. Expect a newer revision/conflict warning, never a silent overwrite.
   Confirm A still holds its text and Undo/Redo. Choose **Keep local copy
   and load latest** (or Keep a local copy before loading): the existing
   ordinary recovery flow makes a new local draft with local history,
   then adopts the remote saved baseline only after safe reconciliation.
   Undo in one window must not remove a remote committed update.
   Reproduce lost write acknowledgement and 429/503 only in the separate
   pinned harness, unless deliberately using a local request failure
   fixture; do not claim this manual exercise proves those races.

6. **Owner discovery, history, original isolation.** Close the owner
   panel, then reload the owner original editor (account locks). Sign in,
   unlock, reopen the original with Open from account, and select Live
   Share… again. Old working copy is discoverable. Check shared state →
   Shared history…; select a retained revision and review the existing
   diff and Open-as-new recovery behavior. History means retained
   snapshots, not every keystroke. A recovered copy never silently
   modifies the original. Open/inspect the original: it remains
   VERSION-ONE until the explicit Save Back.

7. **Revoke and reissue.** In the original owner panel choose the exact
   working copy → Revoke access for everyone → confirm. A/B's next
   successful authorized checks stop remote access, keep downloaded
   local text, and disable publishing. Reopening the old complete link
   is denied. Reissue / change permission with View only and copy the
   fresh link. New recipient View works; the old link remains denied.
   The owner can still read the exact closed/latest saved history and
   explicitly recover it. Creating a separate copy does not revoke
   earlier different copies; verify the UI distinguishes these.

8. **Explicit Save Back.** Review the desired latest shared revision from
   the owner panel and click Save Back to original…; confirm the exact
   destination and revision. Reopen the private original: it now has that
   revision. Repeat with the original changed elsewhere before confirming:
   stale CAS must fail; no unrelated or deleted original overwritten.
   Verify no recipient can use owner history, discovery, Save Back or
   management endpoints. Keep any recovery copy separate.

9. **Security and privacy observations.** Inspect browser network
   requests (do not save a HAR containing synthetic secrets): only the
   localhost proxy/token path, no secret in URLs, referrer, telemetry or
   logs; capability only in the appropriate Authorization header, key
   only in browser crypto. Wrong/missing/malformed fragments fail closed
   without loading ordinary docs. Reloading scrubbed link complains
   access information is missing; no secret reappears in history or
   persistent storage. Check independent popup opener drop, foreign
   postMessage rejection, private/ordinary storage namespace separation,
   no automatic plaintext draft for View, explicit writable mirror
   consent, ordinary draft preservation after revoke/disable and
   explicit recovery only. Test Firefox/WebKit as well as Chromium,
   including popup, clipboard, visibility and IME; fixture containment
   does not substitute for production-origin CSP/referrer/telemetry,
   actual Clerk/passkey, and browser compatibility acceptance.

Stop the server with Ctrl-C and discard the disposable browser profile
and scratch Miniflare installation when done. No synthetic link is
valid outside this ephemeral loopback server.

## Release gates and main divergence

No new infrastructure, costs, config, migrations, actual restore, public
route/proxy or deployment authorized. Production still disabled:

- Reviewed independent restore incarnation marker/config; controlled
  freeze + old Worker/cron/R2 drain before restore, explicit offline
  owner recovery/sanitation/reissue path and policy approval. Arbitrary
  same-config rollback is undetectable. Old rows cannot simply be
  blessed; no age-only uncertain-fence deletion.
- Review optional guest metadata rate binding, existing cross-origin API
  and production configuration, global abuse/cost/storage budgets and
  cleanup scheduling. Account deletion/privacy/archive/recovery policy
  must address retained encrypted working copies and explicit local
  plaintext mirrors; nothing silently deleted.
- Actual visible browser multi-window acceptance above; cross-origin
  telemetry/referrer/CSP/opener/clipboard; real account auth/passkeys;
  offline/IME/recovery/owner idle-lock; browser-specific regressions.
- Full existing CI on exact integrated head (Chromium, Firefox, WebKit,
  unit/lint/type/build) and independent review; the isolated Draft PR's dedicated acceptance and ordinary CI are
  separate from any rollout. No merge or deployment is authorized here.

At the 2026-12-28 rollover comparison, upstream main was
`3d87692e8d1f21c508edf87e5562b1729de10e9d`, common ancestor
`52fbb698c316545365c3acfa5ee9353d43cb7912`. The reviewed foundation
`2bd5578cf1f824c2a7b026aef5946e9c0b7b700f` was 49 commits ahead and
7 behind main (64 candidate changed files, 13 upstream changed files;
the one filename overlap was `src/view/markdown-view.ts`). Recheck
current main before integrating. Create a fresh isolated integration
branch from current main; apply the reviewed candidate delta/commits
with conflict resolution preserving both changes, particularly the
markdown rendering path and latest dependency/recovery work. Review
the resulting exact tree independently, run the local/full gates, and
only then consider an explicitly approved PR/CI/deployment. Do not
merge the prototype or alter main/scheduled production configuration
as part of this preview.

### Isolated integration checkpoint

Latest upstream `main` rechecked as `3d87692e8d1f21c508edf87e5562b1729de10e9d`.
The exact reviewed preview `7e2109575f53bdd533a1e8fdf7e624d445bd550b`
was 50 commits ahead / 7 behind, common ancestor
`52fbb698c316545365c3acfa5ee9353d43cb7912`. On the new isolated
`dot/live-share-692-integrated` branch, merge current main into that
exact preview with two parents (no squashing or force update).
The merge completed automatically with no textual conflicts; all 13
upstream changed files and their tests are retained.

The only filename overlap is `src/view/markdown-view.ts`:
upstream #700 retains the last visible same-document Preview while the
new render stages off-screen, disables/inerts its old controls, cancels
obsolete render generations, updates aria-busy, and clears the old
stage on document switch or render failure. The reviewed Live Share
delta only provides a memory-only initial presentation option and skips
reading/writing the ordinary sessionStorage view preference when that
option is supplied. A diff of the merged source against exact upstream
shows only that option and its three preference guards; all upstream
render/staging/error/cancellation code is retained. The ordinary
presentation preference behavior is unchanged. No new product feature
or production activation is introduced by the merge. Browser execution
of the new upstream Preview end-to-end tests remains pending alongside
Live Share real-browser acceptance (no working installed browser).
