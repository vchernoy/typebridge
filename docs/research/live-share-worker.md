# Live Share local Worker slice (#692)

**Experimental, disabled by default.** This slice implements a separate working-version backend,
not the full Share UI or a deployable collaboration service. The production Wrangler config is
unchanged. It does not enable an endpoint, provision infrastructure, apply a production migration
or modify any private account document. No named invitees, history UI, live polling, browser
integration, or Save Back is implemented here.

## Local API contract

The endpoint prefix is `/api/v1/live/<id>`, with all IDs (document, generation, commit) independently
generated 128-bit random lowercase hex strings by a trusted client. Account owners use their existing
signed Clerk session as `Authorization: Bearer <JWT>`; a recipient uses only `Authorization: Live
<32-byte canonical base64url token>`. Account JWTs and link tokens are not interchangeable, and neither
token nor key is placed in an API URL. The client must generate separate 256-bit random encryption and
authorization secrets. Keep these in the link fragment, not server logs or URL query parameters.

| Operation | Authorization | Request |
| --- | --- | --- |
| POST document | Account owner | generation, nextCommitId, content, tokenHash, role (view/edit), expiresAt, wrappedKey, keyId |
| GET document | Owner or current link | Metadata only; owner also receives the encrypted key envelope |
| GET document/content | Owner or current link | generation, revision, commitId, epoch query (non-secret metadata only) |
| PUT document | Owner or current Edit link | current head fields + nextCommitId + content |
| POST document/revoke | Owner only | current head fields |
| POST document/reissue | Owner only, after revoke or expiry | current head fields + nextCommitId + content + new grant fields |

The create initializes revision and epoch to 1; save increments only revision; revoke closes the
link without changing its sealed revision; reissue increments revision and epoch. Each mutation is
CAS against generation, revision, commit ID, and epoch, with role/expiry checked at the actual D1
mutation, after the R2 upload. Wrong document/old capability receives 404; a current View link
attempting a write receives 403; conflicts receive 409 and current authorized head if available.
Authorized content reads recheck the head after retrieving the immutable R2 object. An already
authorized response cannot be recalled.

The backend accepts only compact `{v:1,iv,ct}` AES-GCM envelope shape (canonical base64url, 12-byte
IV, ciphertext/tag; a wrapped live key is 32 bytes plus tag). It does not decrypt or authenticate
ciphertext on behalf of clients. A future trusted client must bind ciphertext to the version and
document, validate decryptions and generate new IVs. The actual local test uses UTF-8 JSON tuples
`["live-share-v1",docId,generation,revision,commitId,epoch]` for document AAD and
`["live-share-key-v1",docId,generation,epoch,originalId]` for wrapping AAD. Owner wrapping uses the existing
account master key in the browser; the Worker verifies the owner's existing account key ID on
create/reissue, and never accesses private document content. Reissue refuses historical token hashes
and unchanged wrapped envelopes; the server cannot prove the underlying random encryption key
changed. Real client key rotation and envelope/AAD review are still release gates.

D1 contains operational metadata and bounded historical commit/digest ledgers, R2 contains
ciphertext under immutable random keys, and a separate orphan table tracks claimed uploads.
A pending upload becomes written only after the R2 put settles. Aging a pending claim fences it
and allows deleting the key, but deliberately retains that fence: a delayed or unknown writer
might still put after the deletion. When a late successful writer settles, it converts the fence
to a durable discard, so a failed subsequent deletion is retryable across restart. Uncertain
failed/abandoned writes retain fences and may be swept repeatedly. Only settled written claims
can become live; only settled discards can be forgotten after successful deletion. The cap of
64 outstanding claims per account is atomic even for concurrent creation of different document
IDs; it deliberately fails closed when too many unknown writers remain. This is bounded local
prototype recovery, not a full automated production retention policy.

Earlier checkpoints discarded replaced content; the owner-history checkpoint below retains a bounded subset of prior saved revisions. Other limits in this local slice: 16 working copies/account, 4 MiB
sealed content per version, at most 4096 revisions per document, link expiry within seven days. Existing rate-limit
bindings are reused for guest IP and owner account requests; actual request budget (multiple
windows behind one NAT), pricing and a suitable dedicated limit are not yet assessed. These are
conservative **local test bounds**, not approved production product limits.

## Tests and remaining gates

The Vitest suite exercises actual handler routes, SQLite migrations and SQL, signed synthetic
sessions, and a controllable R2 double for interleaving writes/reads. To exercise actual Worker,
D1, and R2 implementations with a pinned local tool (no Cloudflare account or remote binding):

```sh
npm ci
npm install --prefix /tmp/typebridge-live-local-tools --no-save --package-lock=false miniflare@4.20260730.0
node scripts/check-live-share-local.mjs /tmp/typebridge-live-local-tools
npx vitest run server/src/live-share-api.test.ts
```

The local script bundles the unchanged default Worker handler, with an entry that omits its
unrelated named numeric test exports (unsupported by the local workerd). It enables the prototype
only in an ephemeral instance with one synthetic issuer, local in-memory D1/R2 and no external
network calls. The installed workerd supports compatibility dates through 2026-08-06, earlier
than the production date 2026-11-01; the script uses its supported date **only for this local test**.

Before any production enablement:

- Independently review auth, token/key handling, URL fragment lifecycle, client encryption,
  conditional poll budget and rate limits, D1 semantics, per-user quota and retention.
- Add recovery/deletion/expiry and restore fencing; restoring older D1 backups must not restore a
  revoked token. No restore of this experimental metadata is supported.
- Design and verify scheduled cleanup with the existing Worker query budget and abandoned-upload
  failure modes (notably process termination after R2 writes). The local durable fence design
  intentionally never forgets an unsettled writer. Define and verify a quiescence/reconciliation
  procedure that can reclaim permanently abandoned fences without trusting elapsed time alone;
  otherwise a user with 64 outstanding claims will have writes refused. Currently the bounded
  cleanup is invoked by writes and tested directly; it is not wired to production cron.
  Expired/closed current ciphertext remains owner-readable, and consumes the finite document limit.
- Current revoke uses full content-head CAS per the research design. A writer repeatedly beating
  that CAS could delay revocation; consider owner revoke authenticated to the same document and
  generation/active epoch rather than content revision, rejecting stale previous-epoch revokes.
  This is a separate security/API decision, not changed in this local slice. Likewise the local
  4096 revision limit prevents both save and reissue when exhausted; define migration/recovery or
  replacement of a capped working copy without reviving prior capabilities before enabling.
- Explicit owner-only Save Back must use the private account document's own CAS and key ID,
  with a chosen destination and known revision; never auto-overwrite the original.
- Implement UI and real two-window/independent-client acceptance, including focused clean Edit,
  visible unfocused Rendered companion, dirty conflict, hidden/offline catch-up, and local reader
  calculator state. Verify actual production-compatible workerd and browser execution before
  enabling or deploying; the local prototype is not a production-ready service.

### Owner read / Save Back client foundation (separate candidate)

The ordinary account document payload is reused (`title`, `text`, `format`), and the
existing `keys.ts` AES-GCM routines and `session.ts` private account document writer/open
path are reused. The local, unconnected `live-share-document.ts` adapter fetches exactly
the reviewed live head under the owner account's Bearer credentials and authenticates
the document and wrapped key with the live id, generation, epoch, revision and commit id
as appropriate. It checks the explicitly confirmed private target and its reviewed
content, then writes through the usual private revision CAS with `keepDeleted` enabled.
A moved source/destination, wrong account, unauthenticated source, or deleted original
does not silently refresh/retry/recreate. The original unbound checkpoint copied the inspected source revision; the later guarded binding checkpoint now checks both source and private target in the final CAS.

This is a disabled local foundation, **not** a production Save Back UI or general-purpose
endpoint. The bound-original checkpoint below records and authenticates the original binding; the host must show explicit confirmation before wiring this helper. Private backup
rollback/ABA beyond the existing account CAS needs the separate restore fence. Shared
history, local dirty draft protection, normal editor integration, local Undo/Redo,
polling and history/diff/restore reuse are still required. No alternate editor is added.

### Bound original / guarded Save Back (disabled candidate)

Creation now requires an explicitly selected existing private account document, its
revision and an opaque fingerprint of its immutable R2 object identity. The owner's
private document GET returns this fingerprint only while the experimental live feature
is enabled; guest responses never expose the original ID or private fingerprint.
Creation rechecks the original revision and object identity in the same SQL statement
that creates the live head. The original ID is immutable and survives reissue. It is also authenticated in the owner-only key wrapper AAD; changing it in the response prevents decryption without exposing the ID to recipients.
The normal account writer's guarded Save Back path checks the source generation,
revision, commit ID, epoch, grant presence, owner, and bound original ID in the same
SQL UPDATE as the private revision and exact object identity CAS. A revoked copy can
be deliberately rereviewed by the owner, but a revocation racing a previously inspected
active copy fails the write. Private deletion never recreates the document in this path.

A divergent restoration with the same revision but a different immutable object is
rejected. Restoring *all* account and live metadata and objects to an identical old
state remains indistinguishable without a restore epoch outside that rollback domain;
that fence is still a production prerequisite. This doesn't modify the private schema.

Verification of this disabled candidate: 125 nonbrowser test files / 1,133 tests
passed, including 24 focused Worker/SQLite and owner-account client tests. The actual
Miniflare 4.20260730.0 Workerd/D1/R2 harness passed 57 assertions, including a
cryptographically opened private Save Back result and rejected stale epoch, stale
private revision and guest write. Lint, typecheck, format check and build passed.
No browser integration or production deployment was attempted.


### Owner history retention (disabled candidate)

Replaced accepted ciphertexts are retained atomically with their immutable identity,
owner-wrapped epoch key, and timestamps. This is bounded saved revision history, not
per-keystroke replay. Ordinary local history retains periodic snapshots and Undo/change
logs remain separate. The shared path keeps each replaced accepted snapshot initially;
the same newest-10/daily/max-30 and 5 MiB retention rule is enforced in SQL (UTC days and
sealed bytes, not local-day plaintext size), with tests comparing the common pure
retention function at every commit. All pruned ciphertexts become tracked discards.
Before the final CAS there is an atomic reserve for the maximum number of pruned
existing snapshots; together with the consumed upload claim the 64-claim cap remains
bounded. The current live object is never pruned, and R2 sweeps exclude retained objects.

The owner-only GET history route lists bounded metadata and loads exactly one retained
revision by generation/revision/commit/epoch, rechecking ownership and exact object
identity after R2 returns. All guests, including the current Edit and View link, are
denied; prior epoch keys are available only through the authenticated owner wrapper.
A revoked guest may retain what they downloaded before revocation; the server does not
give them new historical data. The adapter uses the same owner decryption path and emits
a normal StoredVersion for existing text diff and open-as-new document recovery. Shared
historical size metadata is sealed bytes, never mislabeled as plaintext characters.
There is no in-place shared restore endpoint, no separate editor, no history UI hookup,
and no per-keystroke replay claim. Full restore/rollback protection remains a separate
production gate.

Local verification for this history slice: 125 test files / 1,140 tests, including 43
focused account/Worker/ordinary-history tests, passed. Actual pinned Miniflare
4.20260730.0 local Workerd/D1/R2 passed 69 assertions, including owner historical
decryption across reissue, wrong owner/guest denial, and rejected current-head history
lookup. The SQLite tests additionally covered 48-revision policy parity, sealed byte
and count caps, concurrent claim reservations, history insert failure rolling back the
head, and prune during an in-flight read. Lint, format check, typecheck, and build passed.
The normal Playwright Chromium download failed with CDN HTTP 403, so no browser test
was executed; browser verification remains required.

### Ordinary editor session seam (disabled candidate)

The shared session adapter works alongside the existing ordinary Workspace, Editor,
StoredDraft and Saver, including the existing change-writer and recovery hooks. It
has no alternate editor/storage implementation and is not mounted by production UI.
Local persistence and remote CAS have distinct revisions; only title/text/format
are projected into the shared store. Local search, Undo/Redo, and calculator state
are not uploaded. The host must pass the normal autosave/private policy and a
separately authenticated encrypted transport. A visible window polls about every two
seconds; generation and content fences prevent delayed responses changing another
document or overwriting in-flight typing/composition. Acknowledged remote snapshots
do not clear newer local dirty edits. Conflicting/unknown writes require reread.
When a new remote baseline would overwrite dirty local text or clear local Undo/Redo,
adoption is deferred until explicit ordinary recovery copy of the complete StoredDraft
succeeds and the host revalidates the same session and unchanged content. This uses
ordinary Editor.load only on changed shared fields. View is independently read-only.

The ordinary host supplies the existing local ownership gate as well as the live grant.
It must call the shared publish step after its normal save promise settles, not from a
callback inside that promise. The disabled adapter is tested both with a controlled
typed store and a test-only encrypted transport to the real Worker handler/SQLite/R2.
Two synthetic windows use actual Editor, Workspace, ordinary Saver/change-writer at
their local persistence boundary; the View follows the Edit's saved revision without
publishing, while the bound private original remains unchanged and the replaced live
revision is retained. Synthetic textarea and IndexedDB commit boundaries are not
browser evidence. Production URL/capability transport, initial shared-document
mounting, local mirror identity/storage ownership, existing host render refresh,
recovery-copy UI, role switching and all real-browser acceptance remain unconnected.

Independent review regressions: an unchanged poll no longer reapplies an unchanged
Editor read-only state (which formerly cleared the pending transliteration digraph).
Native synthetic beforeinput now verifies s → unchanged poll → h becomes ш in both
text and title. A window initially constructed as View has an ordinary View-only
Saver: it cannot switch to Edit just by toggling the textarea. The adapter explicitly
returns false for that attempted promotion; the host must open a separately
constructed ordinary writable session/mirror with the usual ownership and Saver.
An initially writable host may return from temporary View mode to Edit, still
subject to its live grant and ordinary ownership/write policy.

### Encrypted recipient transport / link lifecycle (disabled candidate)

The experimental link is an editor-path marker `?live=1` with the two distinct
32-byte capabilities (token and encryption key), document ID/generation/epoch,
in a strictly validated `#live=1.…` fragment. Consumption replaces the current
URL with the marker before returning any capability and fails closed on malformed,
missing, wrong-route or unscrubbable input. Neither secret is written to storage;
reload requires reopening the original secret link, and independently opening it
in two windows gives independent memory-only handles. Clipboard/browser or other
pre-app history and already-downloaded content cannot be recalled. There is no
production bootstrap or analytics hook; a real route must consume before any
telemetry or other script reads the fragment.

Recipient transport builds only the trusted current page origin's fixed
`/api/v1/live/<id>` path, with exact revision metadata in query parameters, Live
authorization in a header, encrypted bodies, no cookies, referrer, redirects,
caching, or logging. It authenticates exact AES-GCM content at the pinned
generation/epoch and refuses stale/conflicting head writes. This is not a change
to deployed origins: the existing separate Worker origin would require an
approved same-origin deployment/proxy before this route can be enabled.

Explicit owner Create, Revoke and Reissue use the existing signed-in account API,
with no-referrer/no-redirect live requests, bounded response reads and sanitized
live error objects. Create rechecks the confirmed private original and returns
the owner-generated link only after the Worker accepts the exact binding. Reissue
uses a fresh token and fresh encryption key/epoch while retaining the reviewed
content; old recipients cannot fetch the new ciphertext. The ordinary account
client retains its trusted configured endpoint (the same-origin host must supply
that approved endpoint); it cannot be selected by a fragment. Owner editing unwraps
the same owner-only epoch key without needing the guest capability. A guest View
grant still permits owner edits. A closed/reissued epoch ends the old live session;
explicit owner history and Save Back remain separate. An ambiguous response does
not mint another share, refresh a CAS automatically, or claim a save succeeded.

### Disabled ordinary host mounting seam

The new host boot function consumes the incoming fragment before creating any
transport, refuses ordinary fallthrough on missing/malformed live links, and
performs a real encrypted read before mounting. It mints a fresh ordinary draft
identity with the normal new-draft allocator; the supplied ordinary host must
represent exactly that separate mirror and its validated initial content. A View
grant/request constructs a View Saver and cannot be promoted in place. This is
a typed hookup tested through actual ordinary Editor/Workspace/Saver/change-writer
plus actual local Worker/SQLite/R2 and the real new transport, not browser or
production DOM mounting. An owner or anonymous Edit can publish, an independently
opened Rendered/View mirror follows, and the owner's dirty/own-history conflict
still requires explicit recovery before adopting a new baseline. Revocation
protects unsent local text and permits explicit local recovery copy without
remote traffic or any newly granted permission. Neither original Save Back nor
share/revoke/reissue is triggered by polling or recovery. Stale/cancelled
transport responses cannot mutate a newer cached transport head.

Remaining release gates: actual early browser fragment consumption and no
telemetry leaks; approved same-origin routing/proxy; real host mount/render,
ownership, local durable recovery-copy UI and per-window lifecycle;
conditional polling/rate-limit budget; external restore epoch fencing and
definitive cleanup/revision-cap handling; cross-browser end-to-end and
independent security review. No production entry point/route, deployment or
hosted CI is added.

Verification of this disabled transport/host slice: 127 test files / 1,165 tests
passed, including 25 focused transport/ordinary-editor host tests. Lint,
typecheck, format check and build passed. The pinned Miniflare 4.20260730.0
actual local Workerd/D1/R2 harness also bundled and ran the real recipient
link codec and transport against Workerd: 142 assertions passed, including
two independently consumed links, same-origin headers/no referrer/no redirect,
encrypted save, stale CAS conflict, latest read and revoked-link denial.
No browser was installed via an alternate provider or workaround; the prior
Playwright Chromium CDN HTTP 403 remains the browser gate.

Independent review account-lock fixes: passive owner polling reads the account's
non-touch unlocked getter, never extends its one-hour idle time, and requires
the ordinary Account state-change subscription to forget cached epoch keys on
lock/logout (including a hidden window). Disposal removes the subscription.
Explicit create, edit, revoke, reissue, and Save Back retain normal account
activity semantics. Each live owner dispatch has an optional captured-unlock
fence before/after awaiting the signed-in token and immediately before fetch;
normal account writes without this guard are unchanged. The existing ordinary
Save Back writer also carries this guard through sealing and token acquisition.
A lock/abort while awaiting a token makes no mutation request. A lock after
dispatch cannot recall or roll back a commit; owner live writes without a
usable acknowledgement report unavailable, and an acknowledged private
Save Back records its actual committed revision.
