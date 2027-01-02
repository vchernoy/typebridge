#692 — disabled editor entry checkpoint

This is **not** a live document launch. It intentionally rejects all attempted
Live Share opens while the feature remains disabled. The ordinary editor cannot
accidentally restore a different local document behind a live link.

- First inline script in `editor.html` identifies the existing live route marker
  (`?live` or `#live=`), requests no-referrer for this page only, and replaces the
  full current address with a non-secret marker. It retains only a constant
  outcome, not a raw URL, token or document key. All live fragments are discarded
  while disabled, even syntactically incomplete ones.
- That script precedes the existing appearance/storage script. Live pages do
  not read the appearance preference or initialize the ordinary editor,
  account, renderer, recovery, analytics, or any live network transport.
- The entry module imports only the fail-closed decision/status helper. For
  ordinary pages it dynamically imports the unchanged main module, including
  existing comparison/embed paths. The fallback handles blocked inline
  execution by applying the live-only no-referrer policy and still declining live launch. The palette independently skips attempted live routes even if the first script was blocked. An accessible status replaces the
  ordinary editor UI; if history replacement fails, the user is instructed to
  close the window rather than copy the address.
- This cannot erase an originally copied link from clipboard/history of other
  applications or undo a navigation already received by a server. Live token
  and key must be delivered **only** in the URL fragment, never query/path.
- Before enabling, the earliest script must be reviewed to hand off the
  consumed capability once in memory to the authenticated transport/ordinary
  mounting seam, not reintroduce secrets into the URL, persistent storage, DOM,
  or global debug variables. This checkpoint deliberately has no enabled
  runtime toggle, embedded launch, owner UI, working-copy mount, or link
  publisher. The existing tested host factory remains unconnected.
- Tests execute the literal first and second scripts taken from editor.html
  using synthetic browser surfaces, then the actual entry decision/status
  helper. This is not real browser acceptance. The build and offline asset
  manifest must retain ordinary editor assets after entry dynamic import.
- The ordinary standalone service worker and update watcher initialize once
  after page load, or immediately when the delayed main module arrives after
  that event. This preserves offline support for delayed dynamic imports;
  embedded windows still leave registration to their host.

## Disabled main-host integration candidate

The internal `mountExistingMainLiveHost` lease now connects the tested owner
and recipient host factories to the **existing** editor main module. It accepts
only an already-opened, scrubbed top-level live marker, explicit feature
approval, and for Edit, explicit consent to create a separate **plaintext
local working mirror**. There is still no production caller or enabled route.
The early disabled gate discards actual link secrets. A future enabled entry
still needs the one-shot capability handoff and reviewed consent UI.

The mount lease is consumed once before ordinary main initialization. Failure,
abort, a late import or a direct unseeded live import cannot restore an
ordinary document. Only allowlisted plain document fields and a fresh random
local UUID enter the local draft, never the capability, encryption key,
private original ID or shared identity. View construction uses the ordinary
read-only editor and renderer but does not open the document DB, save or claim
ownership. Rendered inputs and presentation are memory-only. View cannot be
promoted without constructing a new explicitly consented writable host.

For Edit, the actual ordinary ownership/Saver commits a baseline first and
then uses the usual local Undo/Redo, change log, recovery journal and version
keeper. The mirror is marked `localLiveMirror` (local ID only), labelled in
Documents for later deliberate recovery/deletion, and excluded from default
ordinary boot choice; the live window does not set the ordinary active draft
hint or enumerate ordinary documents/backups. A deliberately selected local
mirror in ordinary Documents is just local text, not a link. Ordinary account,
history, import, portable sharing, document-switch and settings surfaces are
not installed/exposed in the isolated live host; explicit copy and close do
not switch an existing ordinary editor's document.

The present mount UI exposes explicit Publish, Keep local copy, recovery and
Close; an uncertain server acknowledgement never claims success. Owner link
creation/revoke/reissue, history and Save Back controls still need integration.
Automatic remote publishing after the normal local Saver, browser unload/
recovery acceptance, account-lock UI, and explicit mode-selection consent
before entry are also follow-ups. No claim that this code is currently
reachable from a normal share URL, a deployed feature, or verified in a real
browser.

Synthetic DOM tests exercise the real one-shot lease + forced-mirror boot via
the existing Editor/Workspace/Saver harness, including owner and independent
anonymous View/Edit sessions through the actual encrypted Worker API. They
do not load/evaluate all of main.ts in a real browser. Full Chromium/Firefox/
WebKit acceptance, production proxy/restore-epoch/security/budget gates remain
required.


Rendered presentation and the live session now share one authoritative
read-only role, while local mirror persistence remains independent of
presentation. The live title path preserves exact blank/whitespace titles
in snapshots, saved mirrors, change log and recovery journal; ordinary
documents keep their established trim/fallback behavior. A native text
field cannot represent CR/LF in its title, or CR in its textarea body:
the isolated editor refuses such a snapshot before applying edits instead
of silently normalizing and publishing it. The encrypted owner/history
transport can still read the original payload.

Detach freezes the ordinary surface and stops remote sync first. It drains
in-flight ordinary persistence and attempts to preserve consented local edits
under ordinary privacy rules, releases the captured edit fence before closing
the DB, and never erases recovery data. Failed persistence leaves the text
visible for copying; browser shutdown can still interrupt asynchronous work.


## Disabled auto-publication increment

A specifically consented writable main host now subscribes to the **existing**
ordinary Saver's successful local-save completion, after its in-flight promise
has cleared. It coalesces again for 400 ms after the normal 300 ms local
debounce, then goes through the same guarded CAS save path as Publish now.
There is no separate per-keystroke writer and the remote payload remains only
title/text/format. Ordinary mode and the last-before-private local preservation
path have no remote publication. View-created hosts never publish.

Automatic publication requires a locally persisted clean mirror, valid
ownership, visible editing surface, no active IME composition, no unresolved
remote head/conflict, no outstanding write and a valid enabled lease. A hidden,
Rendered or private window pauses publication; local persistence follows the
ordinary rules, and returning to visible Edit can resume. If a previously
dispatched CAS is interrupted or its response is unknown, no retry occurs
until an authoritative read. Matching already-committed content reconciles
without a duplicate write. A genuinely newer conflicting revision remains
pending and local text/history is kept for explicit recovery. A verified
unchanged head permits another coalesced attempt, not a blind retry loop.
The same locally persisted shared-content intent has a maximum of four failed
automatic attempts, spaced by exponential 1/2/4 second backoff and successful
authoritative reads. Unchanged local-only saves do not reset the budget. After
the budget is exhausted and an unchanged head has been verified, the UI
explicitly pauses automatic publication and offers Publish now; a new
persisted shared edit gets its own bounded budget. No blind retry is made
while an acknowledgement remains unreconciled.

Owner background reads and automatic writes use the non-touch unlocked-key
getter. Only actual explicit Publish/owner operations renew the ordinary
idle-lock clock. A real elapsed-clock Account regression exercises repeated
successful authoritative reads and unavailable automatic PUTs for the whole
one-hour interval and verifies that locking stops further mutation dispatch.
Publish now is available under the same CAS and visibility gates.

Worker-backed synthetic owner/anonymous hosts exercise both automatic and
manual publication, a Rendered window receiving both edits, exact title,
lost-response reconciliation and revoke recovery. Real browsers, production
rollout and rate budgets remain gated. The shipped entry still has no active
Live Share launch or owner controls.


## Disabled owner management controls

An optional owner action is now available to the existing account-document
picker **only if an explicit local caller supplies it**; default production
picker behavior is unchanged. It carries the selected saved account document
ID and listed account key ID into owner controls, which recheck the unlocked
account and immutable original binding. Stale restored account picker rows
do not offer the action. The panel creates a separate encrypted working copy
with a View or Edit capability and a 24-hour expiry. Creating another working copy does not revoke links for existing copies of that original; only an explicit revoke or reissue affects the particular managed copy. Only an explicit Copy
button, after a fresh authenticated check of generation, epoch, role and
grant, passes the full href to the clipboard; it is never rendered as a
DOM value, logged or stored. Closing/locking loses the copyable capability.
A transient picker map remembers only verified or attempted non-secret share
identity while the same account remains unlocked. An owner listing/discovery
API remains a production requirement so shares (including unknown create
outcomes after lock/reload) can be managed later.

Revoke all and reissue are explicit confirmed operations. The existing Worker
requires a closed or expired epoch for reissue; the active-link replacement
flow therefore revokes first and only after confirmed revocation reissues a
fresh token/key. A lost revocation response stops the flow, while a failed
second step clearly says the previous link was revoked and no new link was
confirmed. Revocation is an authorization-scope CAS; reissue still relies on
the exact closed content head CAS. Every owner
mutation additionally checks the originating UI's enabled/lifetime/account
gate **after** awaited token acquisition and immediately before dispatch.
A disabled panel cannot dispatch a stale confirmed operation; a request
already accepted by the Worker is never represented as rolled back. Real
deferred-token tests cover Create, Revoke, Reissue and Save Back while
the account remains unlocked.

The buttons are disabled while an action runs, so the pressed one loses the
keyboard focus. When the action ends, done, failed or cancelled, the focus
returns to that button, or to the nearest one that can be used, unless the
person has moved it elsewhere meanwhile.

Owner history uses the same ordinary History dialog, bounded text-only diff
and Open-as-new recovery content as local documents. Encrypted metadata is
not misrepresented as plaintext size; no in-place restore or shared history
deletion is exposed. The account lock closes and clears decrypted dialogs.
Save Back shows the exact reviewed published shared revision and original
revision with the ordinary diff (bounded previews for oversized text).
Changes during confirmation cause atomic rejection; a lost acknowledgement
requires reread, and an already-matching original causes no duplicate write.
No unpublished local or guest edits automatically write the original.
Opening a fresh owner Edit/View window is an optional explicitly injected
launcher hook; the deployed account picker/route and cross-window account
handoff are not enabled.

Synthetic DOM tests click the existing optional account picker, View/Edit
creation/copy and rotation, actual shared History dialog, recovery, explicit
Save Back, revoke, unknown responses and account-lock/stale confirmations
through real Account and Worker handlers. No real-browser or production
authorization claim. Recipient capability handoff and explicit local mirror
consent remain a separate next slice.

### Disabled recipient launch seam

Shipped editor.html still has a literal null localRecipientLaunch. There is
no URL, storage, global flag or production import that enables it. A
source-injected isolated test replaces only the null with a one-shot callback.
The first inline script checks the actual scrubbed path/query/hash before
passing the captured original parts to that callback; a failed or no-op
history replacement never hands over a capability. The test entry must call
the launcher after the ordinary disabled entry has finished and the status
DOM exists. Reopening the original complete link is required after reload.

The anonymous launcher verifies the same-origin encrypted share and reveals
only the capability's allowed mode, not the document text or credentials.
View is the first choice and stays memory-only; Edit requires an explicit
button naming plaintext local recovery and automatic publishing. A View-only
grant exposes no Edit action. Selection re-reads the authenticated snapshot
before entering the existing main one-shot lease; there is no private
document fallback. Writable presentation can switch Edit/Rendered via the
already tested common host; a memory-only View host cannot promote in place.
Cancellation, disable and changed isolated location fence each fetch and any
late mount. Store disposal drops in-memory key/grant references and invalidates
late responses, but cannot undo downloads or committed writes.

Tests use actual inline source with a test-only callback, DOM events, actual
Worker route handlers and the ordinary main surface/Workspace/Saver gate.
Two independently opened windows share the same authorized content, yet have
separate local identities; private original remains unchanged. Revoked,
expired, mismatched, malformed and failed-scrub links and cancelled/disabled
preflight cannot mount. This is not an executed real browser entry or deployed
route; authenticated owner discovery and cross-window owner launch, official
browser acceptance and production security/operational gates remain pending.

Both the standalone recipient adapter and the disabled module fallback use
the same lightweight scrub helper and verify the live Location after
replaceState. A no-op or mismatched replacement with a surviving secret
is scrub_failed; an old early-success marker cannot bypass this check.
Direct adapter fetches are also gated on the address remaining sanitized.
Tests model a mutable Location rather than treating a spy invocation as proof.

### Disabled owner discovery

The explicit saved-account original picker now queries the authenticated
owner-only Live Share list on every open, including after lock and fresh
unlock. The D1 query filters owner_id and immutable original_id and selects
only public owner-management metadata, never ciphertext, wrapped keys, token
digests, private original fingerprints, or document text. Existing account
rate limits apply. Normal create atomically caps all copies per owner at 16;
this listing also has deterministic ID-ordered 16-item continuation to
handle restored over-cap metadata without silently omitting active links.
It is a moving listing, not a cross-request snapshot: Refresh / first page
rediscovers changes made in other windows. The panel displays More when a
continuation exists, and exact current head/original checks precede every
management action. It does not reconstruct any prior guest token or silently
revoke a different working copy. A single listed copy may be selected by
default; multiple copies require explicit selection. A new copy remains a
separate explicit operation. Copyability of a freshly issued link is only
in memory for that current panel selection; switching or closing intentionally
drops it. Existing distributed links remain valid until revoked or expired.

No owner cross-window credential bridge, production activation, deployed
route or actual browser acceptance is added by this discovery increment.

### Disabled owner working-copy window launch

The optional owner panel popup reservation hook runs synchronously in an
explicit Open owner View/Edit click. The reviewed source is checked before
handoff. The fresh fixed /editor.html?live=1 URL has no fragment, guest token,
key, original/share ID or descriptor. An isolated source-injected child
receiver, called only after the disabled entry finishes, uses an exact-origin,
exact-window one-shot nonce handshake. It accepts only the selected identity,
original ID, account key ID (identifier, not key), and mode; rejects extra
fields; releases its opener before acknowledging; and has a bounded timeout.
Acknowledge means selection received, not sign-in or document open. The
opener cancels an unconfirmed pending reservation; after successful handoff
the child is independent. No production entry calls this receiver or hook.

The child requires its own fresh sign-in and unlock through the existing
Account methods; no master key, guest credential, shared account object,
persistent descriptor, or original content is transferred. Its isolated
auth-only UI offers no setup, account key changes or ordinary document
picker. View explicitly stays memory-only; Edit explicitly consents to
plaintext local recovery and automatic publishing. Both use the ordinary
main editor one-shot lease. The actual local entry requires the fixed
same-origin account API; deployed proxy and production enablement are not
changed. The owner transport binds the selected original/key identifier
and epoch, rejects older or same-revision-divergent state, and rechecks
current authenticated content. Closed/reissued links cannot reopen a stale
selection. An owner View host cannot publish, while a separately selected
owner Edit host can edit even if the guest link is View-only. Child account
lock permanently ends that window's remote access and clears the epoch
key without throwing away already-downloaded/unsent local text; pending
writes may already have committed. A new child must independently unlock
again. Owner management and explicit Save Back remain in the original
account window. No shared write automatically changes the private original.

Synthetic exact-window message events, DOM controls, real Account
sign-in/unlock, actual Worker route handlers, and ordinary Editor/Workspace/
Saver/main mount gate tests cover this wiring. Real popup/opener behavior,
Clerk/passkey UI and real Chromium/Firefox/WebKit acceptance remain required.

Owner lifecycle fences retain only opaque unlock stamps (WeakMap identity,
key ID and symbol), not the Unlocked object or master CryptoKey. Operation
code obtains the key only for the immediate crypto operation; the store's
epoch key cache is cleared on lock, observed disable, and disposal. A fresh
unlock of the same account cannot revive the former bound session. The
child's guarded unlock/passkey path checks cancellation before installing a
key and locks its exact installed stamp immediately if the child closes
while account refresh is in flight. A later independent unlock is not
locked by an older cancellation. Ordinary account callers retain their
existing unguarded behavior. Deferred actual Account/Worker tests cover
closing before install and after install while refresh remains withheld,
plus same-account fresh unlock, disable and disposal.

The optional guarded unlock refresh also fences all account state changes
against that exact installed stamp, before network dispatch and after any
response. Delayed valid, 401, not-invited 403, different-key or empty-key
responses from a cancelled old flow cannot expire or lock a later fresh
unlock; the same responses for the still-current stamp continue to apply
the authoritative account state. Ordinary unguarded refresh is unchanged.

### Revocation fairness hardening (disabled)

Revocation is now an atomic authorization CAS on owner, selected share ID,
immutable original ID, generation and authorization epoch, NOT on content
revision. The owner confirmation targets that link epoch; normal content
PUT and reissue still require exact full-head CAS. Fast editing participants
cannot starve this security action by advancing revisions. Every PUT that
committed before the revoke statement remains accepted, with normal retained
history; any later competing PUT, including an upload already in progress,
fails the existing authorization/head CAS and is cleaned up. The response
identifies the actual final closed revision. A stale confirmation for an old
epoch cannot revoke a fresh reissue, and no different owner/original can
change the grant. The owner metadata-only revoke inspection does not depend
on downloading or decrypting a changing content snapshot. Reissue of an
active link first closes that selected epoch, loads the exact final accepted
closed head, and then uses the existing strict reissue CAS with fresh token
and encrypted key. Unknown revocation acknowledgement stops the workflow,
never claims rollback or automatically issues a new link. A full identical
external D1/R2 restore can still resurrect old epochs and remains a separate
production gate. Local actual Worker/D1/R2 and owner-confirmation regressions
exercise fast writers, delayed upload, reissue race and original isolation.

### Revision-cap recovery (disabled)

The 4,096 accepted-revision cap bounds a working copy's immutable commit
ledger. Reaching it is an explicit read-only state, not a generic conflict:
no more remote publishing or automatic retries occur, local unsent text
and Undo/Redo remain available for the ordinary Keep local copy and
recover/load-latest flow. The final accepted revision and retained server
history remain readable to the owner; explicit revoke, Keep latest as
local copy, history recovery and Save Back remain available even at cap.

In-place revision/epoch reset is intentionally not supported: history's
(doc_id,revision) primary key and monotonic identities must not be reused.
The explicit owner continuation requires first revoking the old cap link,
then reviewing that exact closed source. It creates a separate new
working copy (new ID/generation, revision 1, epoch 1), same original binding,
fresh independent encryption key/token and explicitly chosen View/Edit
permission. It does not transfer unsent guest drafts, overwrite the old
copy/history, write the private original, or reuse prior identities. A
unique immutable continuation source in the *not deployed* additive
Live Share schema prevents duplicate successors after a lost response or
concurrent attempts. Discovery labels old and new histories separately.
The exact source, closed grant, original existence, new token and account
slot are fenced in the atomic D1 INSERT after R2 upload. At the existing
16-copy account limit, creation is refused (also when contenders race for
the last slot); owner can still recover locally or explicitly Save Back.
No hidden deletion/archive quota change is implied. A future production
policy may provide explicit deletion/archive slots or a redesigned
generation-aware same-copy history; neither is implemented here.

Opening a new window from a capped Edit link is memory-only View, including
when the cap is reached between the consent screen and the authenticated
mount read. No unnecessary plaintext writable mirror is created. An
existing writable window keeps its ordinary local recovery copy and
read-only final state. The owner does not advertise copying/reissuing an
Edit link at cap; an ambiguous continuation directs them to refresh
discovery rather than retrying blind.

### Polling and request budget (disabled)

Prior polls fetched fresh head metadata, followed by exact ciphertext from R2
with D1 head checks before and after. At the healthy two-second target, one
unchanged visible window therefore made 60 requests, 90 D1 head reads and
30 object reads/minute, regardless of document size. Six windows would make
360/540/180 respectively (up to 720 MiB of sealed object bytes/minute at the
4 MiB object cap, plus JSON overhead). This prototype now reuses only a
previously decrypted in-memory snapshot when a fresh authenticated,
no-store metadata GET identifies the same revision, generation, commit
and epoch, grant role, expiry and size (owner additionally checks original
binding, wrapped key and current unlock stamp). A first read, new head,
changed metadata, or write with potentially ambiguous acknowledgement
requires exact ciphertext retrieval/decryption. Revocation/expiry still
requires a successful authenticated head and is never inferred from cached
data. Cache references are discarded on denial, owner lock, disable or
dispose; ordinary edit/recovery content already downloaded remains local.
This relies on immutable committed object identities; it cannot detect
out-of-band same-identity object corruption on every unchanged poll.
External identical restore fencing and periodic integrity/operational checks
remain separate gates.

Local actual Worker handler + SQLite D1 + R2 instrumentation exercised eight
independent stores (two authenticated owner, six guest, same grant), 30
unchanged checks each: **240 requests / 240 D1 head reads / zero R2 gets**,
less than 168,000 total response-body bytes for the synthetic minute. One
initial or changed-head burst for all eight: 16 requests / 24 D1 head reads /
8 R2 reads (up to 32 MiB sealed ciphertext). The pinned actual
Workerd/Miniflare harness also checks that all eight stores issue 240 metadata
GETs and zero content GETs after warmup. These are operation counts, not
production edge throughput or browser rendering latency. Continuous six
window usage for an hour implies 10,800 healthy metadata requests and head
reads, before mutations and changed documents; a whole day implies 259,200.
The 2-second interval is a healthy-network target, not a service guarantee.
It is a polling cadence, not a remote publication promise: ordinary local
autosave waits 300ms after edits, then live autopublish coalesces a further
400ms. Continuous keystrokes can defer publication until a typing pause;
separated edits every second can attempt about 60 PUTs/minute per window.
The existing guest upload cap is 10/minute across one grant and IP (owner
publish independently 10/minute across one account), so even one such
editor can hit the cap and six concurrent guest editors must share it.
After a 429, automatic publishing pauses at least 60s; normal local
persistence and Undo/Redo keep subsequent edits, and the resumed attempt
publishes the latest eligible coalesced state only after reconciliation.
The status explicitly reports rate limiting and unsent local edits; no
one gets a promise of instantaneous or 2-second outbound visibility.

No deployed binding, paid infrastructure, deployment or configuration changes.
The optional source-only `LIVE_HEAD_LIMITER` is intended to be configured at
240 lightweight guest metadata requests per 60 seconds in a separate local/
pre-release environment. If absent, it falls back to the existing 120/minute
READ_LIMITER. It is intentionally omitted from production wrangler.toml; a
reviewed configuration is required before a six-guest rollout. Existing
configured rate limit bindings (120 reads, 10 uploads, 60 account
operations per 60-second period) use distinct live-only keys:
- Guest lightweight metadata (intended 240/minute) and ciphertext read
  (120/minute) lanes, each bounded per IP and per SHA-256 capability hash (one unique active token per share epoch). Other
  guest requests use their own bounded read/upload lane. No raw token is a
  rate key, and invalid arbitrary tokens cannot exhaust a known valid
  grant's rate lane simply by knowing its document ID.
- Owner passive metadata and ciphertext read lanes per authenticated
  account; publish separate (10/minute), metadata-only explicit inspection,
  controls and revoke each separate (60/minute). Poll or publish saturation
  cannot exhaust the owner's revoke lane or its metadata-only confirmation.
  Ordinary account/short-link keys are unchanged.
- A synthetic minute-limiter test uses the proposed 240 head budget and
  existing other limits: two owner and six guest windows on one grant/IP
  perform 30 head checks each; eight changed-head fetches use separate
  content lanes. Six guests consume 180 of 240, leaving 60 requests of
  margin. Eight guest windows exactly exhaust the proposed head lane; the
  241st request is rejected even from another IP. Without the dedicated
  binding, the fallback 120 limit supports only four guest head windows
  at this target. Ciphertext reads and uploads deliberately retain smaller
  budgets. Six guests continuously fetching a changed head every 2 seconds
  would request 180 ciphertext reads/minute; only 120 fit, so high churn
  backs off. This is explicit, not a production fanout promise. Rate limits are edge-local/approximate with
  these bindings, not globally atomic; distributed invalid-token traffic,
  request cardinality and account-wide aggregate costs need an operational
  design before enabling. Actual pinned Miniflare also runs a fresh separate
  in-memory instance with all four rate-limit bindings: 240 guest head
  requests succeed, the next is 429, independent ciphertext remains
  accessible, owner poll and publish saturation still permit explicit
  inspection/revoke. This emulation does not establish production edge
  fairness. No live rate enforcement is guaranteed if bindings
  are absent in a local test environment.

429 includes Retry-After: 60; automatic client polling waits at least a
minute before retry (other unavailable failures 4/8/16/32/60 seconds plus
small jitter), and automatic publication honors the same minute cooldown
even when subsequent local edits arrive. Recovery and explicit user
actions remain conservative, preserving unsent content; a failed or
unknown write never becomes silently acknowledged, and access is never
assumed from an unavailable head. Successful authenticated reads restore
normal polling. Disabled release decision options are to keep this cap
and dynamically slow larger groups, provision separately scoped read
capacity with a global abuse/budget fence, or evaluate shared connection/
push mechanisms before claiming arbitrary visible-window support. No
production service-wide quota, edge-wide fairness or cost promise is made.

Existing orphan-claim sweep runs opportunistically after upload/replacement;
the deployed scheduled Worker currently sweeps only ordinary short links,
preview images and account objects, not live objects. Before enabling,
bound a dedicated live sweep against the scheduled invocation query
budget and address durable abandoned fences (do not drop unsettled fences
until writer quiescence is proven), plus an explicit user-approved
archive/deletion and storage-quota policy. No cleanup scheduling or
production data retention behavior changes in this rate-budget slice.

Observed outer feature disable, abort or route/isolation loss is terminal
for a mounted recipient or owner session. The same one-shot lifetime
predicate fences dispatch and post-await adoption; re-enabling the flag
or restoring the route cannot revive an old transport. It disposes the
transport's cached snapshot/key/capability and cancels in-flight work.
Local editor text, Undo/Redo, ordinary isolated draft and explicitly
requested Keep local copy remain separate from remote authorization
(with the ordinary identity, privacy and storage checks intact).
Ordinary temporary local pause, hidden windows and Rendered presentation
do not end the outer lifetime. Already-dispatched mutations can still
have committed; terminal access loss makes no rollback claim.

### Scheduled orphan cleanup (disabled)

The ordinary scheduled handler now has a separate local-only
`LIVE_SHARE_CLEANUP_ENABLED=1` gate, deliberately absent from the deployed
configuration. It can operate in a maintenance test with the live fetch API
disabled. No existing schedule or deployment is changed. It reserves up
to four batches of 100 tracked live objects per invocation; each batch
uses at most two D1 statements and one R2 bulk delete. Existing worst case
is 30 short-link statements + 2 unfinished preview + 10 account cleanup
= 42; four live rounds add at most eight, totaling 50. Four rounds remain
bounded even on failure and continue to other due claims after a failed
delete. A local full-backlog test counts exactly 50 statements and 400
settled live keys removed; the following invocation finishes the backlog.
Ordinary cleanup stays unchanged when the live flag is absent. The pinned
actual Workerd local scheduled-handler harness also drains a 405-object
backlog in two invocations (400 then 5), retains a fresh claim, permanently
fences an aged uncertain writer and preserves current/history/private bytes.

The D1 selection/fence is atomic, with a retry timestamp so concurrent
sweeps do not take the same due set. Fresh pending/written claims (under
one hour) are not selected. An old pending upload becomes permanently
uncommittable `fenced` before the R2 delete; a delayed put may still
materialize, so its claim must survive this deletion and every retry until
that writer reports settlement. A settled late put becomes a new immediate
discard rather than a live revision. Aged settled `written` and already
settled `discard` become retry-dated discards, with 60s delay before
selection again after an ambiguous/failed delete. Drop a discard only
after successful R2 deletion and matching retry stamp; never drop an
uncertain fence. Code relies on fresh independently generated CSPRNG
object names per upload (no intentional reuse). Under an external restore,
no automatic cleanup is safe until quiescence/fence procedures below.

Only tracked objects in the live namespace that have no current,
retained historical or private document reference can be selected.
The check protects references globally, independent of the claimed
owner. Expiry, revoke and the revision cap do not delete current or
retained history; ordinary account deletion semantics are unchanged.
Untracked objects (for example, after an inconsistent external restore)
are *not* automatically discovered/deleted by bucket listing: absence from
the restored database alone does not prove that an object is orphaned.
The per-account 64 unresolved claims bound remains fail-closed; a truly
abandoned uncertain fence can reserve a slot indefinitely. To reclaim
such slots, the operator must prove there can be no late R2 writer/delete
from that incarnation (stop and drain all old traffic, retries and jobs,
then verify protected references and object inventory). No age-only
fence erasure, account-wide deletion or hidden archive behavior is
implemented. Real operational monitoring and user-approved storage quota/
deletion policy remain rollout gates.

### External restore epoch fence: research only, release blocker

Problem: D1's documented point-in-time restore can lose all data written
after the chosen bookmark ([D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/),
[restore API](https://developers.cloudflare.com/api/d1/time-travel/methods/restore/)).
If a revoked epoch or newer accepted or private revision disappears from
D1, restored rows can be byte-for-byte identical to an older valid state.
The revision/commit/epoch/token ledgers, ordinary private CAS/fingerprint,
and R2 claim fences are all in or derived from that same restored state.
No SQL check, client fingerprint, cached head, or restored ledger can
distinguish the two indistinguishable histories. A D1 bookmark is opaque
and can advance with internal activity, not a stable application epoch.
R2 itself supplies strongly consistent object operations and atomic
conditional writes ([R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/)),
but does not make the D1/R2 pair a single atomic backup or transaction.

Options for a future reviewed rollout:
1. **Controlled restore incarnation** (smallest operational solution):
   maintain an independently persisted monotonically advanced restore
   incarnation outside the D1/R2 snapshot/restore scope. Each grant,
   active owner/guest session, upload claim and guarded Save Back source
   must bind to this incarnation. Check it fail-closed on every active
   operation and before its final authorization/CAS; after an incarnation
   mismatch, old capabilities cannot read/edit and old writers cannot
   publish/reuse claims. Reopen old retained content only through explicit
   owner recovery, then freshly issue credentials and keys for a current
   incarnation. Store the authority in a separately managed control-plane
   configuration or strongly consistent object with atomic conditional
   update; never cache an older marker as valid during recovery. An
   environment/config marker alone requires a traffic freeze and old
   deployment drain (several Worker versions/isolates might otherwise
   coexist). This protects **controlled** restores only; an out-of-band
   rollback without advancing the marker is still indistinguishable.
2. **Independent monotonic authorization/head ledger** (stronger
   automatic rollback detection): an external authority records the
   latest accepted generation/epoch/head and irrevocable revocations
   outside the D1/R2 restore scope. A separately governed Durable Object
   could serialize operations with transactional strongly consistent
   storage ([Durable Object storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)).
   Its own storage also supports point-in-time recovery, so it must not
   be restored together with the protected state. D1/R2 become a
   reconciled projection; never acknowledge a mutation until the external
   authority durably records it. Design a fail-closed reservation/commit
   protocol for a crash between marker/ledger writes and D1/R2 CAS; a
   second database or external counter alone does not make these atomic.
   This could detect uncoordinated rollback of D1 even without a planned
   incarnation advance, provided the independent authority survives.
   Per-share/request checks increase cost and operational complexity.
3. **Independent R2 marker** is viable for an intentionally D1-only
   restore if the marker is excluded from rollback and strongly read/
   conditionally updated by a protected administrative authority. It
   does not suffice if the bucket/marker and D1 can both be rolled back;
   independent restore scope and an explicit controller are essential.

Required controlled-restore procedure before consideration of activation:
- Freeze Live Share reads/writes, guarded Save Back, cleanup/sweeps and any
  other writers that can interact with restored state; block old routes/
  credentials and prove old Worker/cron/in-flight R2 work is drained.
  If quiescence cannot be established, do not discard unresolved fences.
- Advance the independent incarnation (never move it backward; require
  a recorded, authorized recovery operation). Restore D1/R2 from known
  compatible points; verify current/history references, wrapper/key
  bindings, private original fences, object inventory and integrity.
  Treat unknown/pruned/missing objects and post-backup acknowledged edits
  as potentially lost; don't infer they were never accepted. Keep
  existing local drafts for explicit recovery.
- Mark restored grants ineligible, stop all old sessions and stale
  Save Back confirmations, isolate pre-restore upload namespaces/claims.
  Never merely reset a revision counter or re-enable an old token.
  Make owner recovery/history review explicit, reissue using fresh keys,
  tokens and current incarnation only after source verification.
- Validate restored access and failure cases (including identical
  rollback, late writer/delete, missing authority, old isolate, owner
  lock and divergent private original), then resume only new-version
  clients/workers and bounded cleanup deliberately.

No marker, new external service, credential, production route or restore
operation is provisioned in this candidate. Both the automatic fence and
the exact approved operational procedure must be independently designed,
implemented and acceptance-tested before production. The current disabled
tests and cleanup cannot claim external identical-rollback protection.

### Controlled restore incarnation guard (disabled implementation)

This implements only the fail-closed seam for option 1 above; no production
marker, data migration, repair or backup/restore has been performed.
The independent non-secret `LIVE_SHARE_INCARNATION` Worker configuration
is a 32-character lowercase hexadecimal random incarnation ID, not a key
or access token. It must live outside the protected D1/R2 restore scope.
It is intentionally absent from deployed config. The additive not-deployed
schema creates an **empty** singleton `live_share_incarnation`; no fetch,
scheduled job or migration code auto-initializes or rewrites it.
The local fixture explicitly provisions a synthetic matching marker.

Every Live Share API request checks the singleton against the independent
configuration before user/token authentication, rate processing or any
live metadata/content access. Missing/invalid config, missing singleton,
mismatch or singleton read failure produces a generic unavailable response.
Current-copy metadata, discovery, owner/guest reads, retained history,
create/continue, content CAS, revoke/reissue and guarded Save Back also
check the incarnation in their SQL scope. Upload reservations and
settled/uncertain orphan claims are incarnation-bound and scoped to
cleanup; an old writer cannot commit after the singleton changes. A
private guarded Save Back performs a fresh source/binding check before
upload, then includes both the exact source incarnation and singleton in
the existing private atomic CAS. The ordinary unguarded account routes
retain their existing behavior; they make no singleton query.

Simply replacing the singleton with a new ID **does not authorize any
restored document, grant or claim**. Each copy is bound to its immutable
creation incarnation; versions and claims inherit that association.
Old-incarnation rows, R2 ciphertext, key wrappers, retained history and
claims remain physically intact but unavailable through normal owner/
guest Live Share operations, including history, discovery and Save Back.
Old rows continue counting against the existing storage/document/claim
caps; no silent quota reset, deletion, in-place rebind or token/key
reissue is provided. A new copy from a verified private original can be
created only after explicit fixture provision of a matching current
singleton and with the ordinary available quota. Old owner recovery
and controlled sanitation/reissue require a separately reviewed and
approved offline recovery path before any production rollout; one may
need a tool to inspect exact old encrypted snapshots under owner-only
authentication, create new independent identities/keys/grants and fence
or archive the old data without bypassing consent or overwriting original
documents. This is intentionally not implemented by changing a singleton
or blessing old rows. No automatic release of old-incarnation uncertain
claims is permitted.

The healthy poll now makes one additional D1 singleton read per live API
request, not an additional R2 request: eight visible windows at the 2s
target make 240 metadata/head reads plus 240 singleton reads per minute
(480 D1 statements; zero R2 reads on unchanged data). Cold/changed bursts
also check the singleton per request. Pre-authenticated rejected live
traffic can consume a singleton read, so aggregate abuse/cost budgeting
and edge ingress rate protection remain release gates. Scheduled cleanup
checks the singleton inside the bounded claim selection/finalization
SQL, retaining the existing 50-statement upper bound, and cannot select
old-incarnation claims even with a newly provisioned singleton.

Local synthetic tests restore exactly the same D1 rows and token ledger
after revocation and preserve all R2 bytes. They intentionally demonstrate
that same-config rollback is undetectable; then rotate the independent
configuration and verify unavailable responses, no old grants/read/history/
discovery/revoke/reissue/publish/Save Back/cleanup. After test-only singleton
provision, old rows remain invisible and immutable and no old claim is
removed; a newly created copy works and ordinary private writes work.
A held R2 upload and private Save Back CAS are fenced when the singleton
changes. Actual local Workerd tests use a temporary local D1/R2 persistence
directory and a disposed/restarted Worker with a different configuration,
not a remote restore or new cloud resource.

For a real controlled restore, the operator MUST first freeze ingress and
drain all old Worker versions, in-flight R2 put/delete, scheduled jobs and
retries, then advance the independent config and restore the protected
D1/R2 data. Do not permit old workers with the old marker to serve traffic
against restored old data. Do not restore the independent marker with
the database. Validate the mismatch, preserve all old content, complete
the separately approved offline owner recovery/sanitation/reissue design,
and only then provision the new singleton and resume new-incarnation
traffic. Without that operational freeze/drain, a previously authorized
read or already-dispatched R2 operation may still complete; the SQL
checks do not claim cross-system transactional rollback. Arbitrary
out-of-band restores without rotating the independent configuration, or
restoring it too, remain **undetectable**; the external monotonic
authorization/head ledger (option 2) remains necessary for that stronger
guarantee. No live production activation until this policy is reviewed,
implemented where required and independently acceptance-tested.
