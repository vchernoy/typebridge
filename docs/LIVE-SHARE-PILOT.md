#692 — real Live Share integration (disabled-by-default follow-up)

## Pinned production transport and invitation membership

The existing Pages app and API are the only production pair:
`https://typebridge.net` → `https://api.typebridge.net/api/v1`. No new domain,
database, Worker or identity store is required. The endpoint must have this
exact canonical spelling (optional trailing slash); an explicit same-host
loopback-only fixture may use a second local port. A capability contains no
endpoint. Live requests use explicit cross-origin CORS where needed, omit
cookies, reject redirects, avoid referrers and HTTP caching, and send only
the grant in its authorization header—not the encryption key. Guarded
owner reads and Save Back use the same pinned endpoint. Existing ordinary
account requests remain on the existing account API.

All authenticated invitees admitted by the existing Worker Clerk issuer,
authorized party and `AUTH_ALLOWED_USERS` subject check may own Live Share.
There is no second owner list. A guest remains anonymous, but every guest
head/content/commit authorization checks the row's owner against the same
current invitation policy, including final CAS after an R2 upload.

Removing an invitee denies newly authorized owner and guest operations.
A Worker version retains its configuration and a previously dispatched
operation may finish. **Before removing and later readmitting a subject**
freeze affected ingress and drain old workers/in-flight writes; exclude
the subject and durably revoke every active grant for it in existing D1,
setting token/role/expiry to NULL without changing original, snapshot,
wrapped key or commit ledger. Verify the count of remaining grants is zero
before readmission; reissue only with fresh token/key/epoch. A configuration
change alone cannot prove revocation occurred during a period with no
traffic; re-adding a subject without this recorded revocation would make
its unexpired old capability eligible again. Account removal is not account deletion; no automatic plaintext removal or resurrection is claimed here.

## Real opt-in application entry

The application defaults to the original disabled early gate; only an
explicit build-time `VITE_LIVE_SHARE=1` includes the bundled recipient
entry, and only the exact pinned configured HTTPS account API can be used.
The first inline script scrubs the capability before any module starts.
The bundled entry receives one captured descriptor via a closure, without
a global URL-secret bridge. Independent owner windows start from an empty
scrubbed location, validate the existing opener handoff, detach the opener,
and authenticate separately. The ordinary saved-account document picker
shows Live Share management only with an unlocked account, the enabled
build, and a positive server readiness indication from the existing
authenticated document-list request. For the embedded editor, the
Settings-owning host keeps the account and key operations on its page.
It accepts an explicit connected same-origin editor selection and recovery
callback, not an account or keys passed from that frame.

The synthetic acceptance fixture now runs the **actual application entry**
at loopback port 4179 and the actual Workerd API behind a separate port
4180. Only Clerk sign-in is synthetic. The fixture checks no network grant
or key leakage, separate-origin CORS, no credentialed guest requests,
ordinary editor recovery and the existing acceptance flows. The ordinary
disabled build is separate. These changes have source/compiler checks;
real browser and exact workflow acceptance must be rerun on the candidate.

## Remaining rollout gates

Production build and Worker configuration remain disabled. Before any
enablement: independently review this follow-up, rerun dedicated browser
acceptance and normal CI, confirm existing production origin and CSP
(including authenticated owner popup and embedded Settings host), existing
invitation policy, controlled restore/owner recovery, explicit whole-account erasure/retention
policy and global abuse/cost budgets. Provision the independent incarnation
marker, apply the reviewed existing D1 migrations and confirm existing
bindings and rate limits, deploy the reviewed Worker with its gate off
then verify readiness without real content; activate only under the
operator-approved rollout order. A guest token cannot bypass either
gate. No new production resource is implied or authorized here.
See LIVE-SHARE-BOOT.md and LIVE-SHARE-LOCAL-PREVIEW.md.


## Original deletion and ingress protection

Apply migration 0005 after 0004 and before enabling any Live Share build/API.
The Worker readiness check requires both lifecycle triggers, not merely the
incarnation. D1's account DELETE CAS atomically marks every copy tied to that
owner and original as permanently archived and clears all capability grants.
A competing guest write can only commit *before* deletion; no late upload can
publish afterward. This trigger is independent of the Live Share flag.
The private document can be intentionally recreated using ordinary account
semantics, but its archived prior shares can never be reissued, continued,
edited or Saved Back. Fresh shares of that newly saved original have distinct
identities. Other users' and other originals' copies are untouched. Owner
metadata and history remain encrypted and recoverable by exact owner identity;
the owner panel exposes local recovery for archived copies if the original
is present again or the owner panel was already open. Recover wanted versions
before deleting; the current account picker does not list archives for an
absent original. This is **not** a permanent whole-account erasure mechanism,
and receiving a copy before revocation cannot be undone.

Before a Live route consults D1 readiness, the existing per-IP read/upload/
account/head limiter admits it. Owner preauth ingress has its own per-IP
lane (no raw token, owner identity or document ID) and the existing
authenticated-owner lane remains. Invalid and valid credentials alike cannot
run unbounded D1 readiness or JWKS calls from one IP. These are rate limits,
not a global monetary cap; shared NAT users can see 429 and distributed
traffic still consumes resources. Existing document 4 MiB ciphertext,
16 live copies/account, 4096 revision and 64 outstanding claim limits and
bounded history remain in force. Existing 120/min read fallback covers up
to four healthy visible recipient head polls at two seconds; keep the pilot
small (e.g. owner plus one or two guest windows). No new binding is required
by code; dedicated head binding is optional. Enable only with the existing
production limit bindings verified. Use the existing disabled-by-default
Worker switch as the immediate ingress kill switch; preserve storage and
do not remove the lifecycle trigger.

## Minimal operator enable/restore sequence

For a fresh pilot, confirm current account invitation policy, exact API
origin/CSP, existing D1/R2/limit bindings, and that no prior live rows exist.
Apply migrations 0004 and 0005 through the normal reviewed migration workflow
if not already applied. Generate one fresh random 128-bit hex incarnation in
the operator's controlled environment (not from a guest, log or client).
Set the existing Worker config and singleton to that exact value while
Live Share remains disabled; verify marker and migration readiness. No new
DB or domain. Validate disabled ordinary account flows, then allow the
reviewed enablement with the exact existing invited account admission.
The frontend build remains explicitly opt-in and can be withdrawn independent
of the API. First real pilot should use a disposable nonsensitive document;
confirm owner management, guest view/edit, revoke and Save Back, then monitor
existing traffic/CPU, D1 rows, R2 storage, quota errors and 429s. Disable on
unexpected behavior. This is not a recommendation to disclose private
documents during a pilot.

For any actual restore or rollback of D1/R2, first close Live Share ingress,
drain old Worker versions, Cron and unresolved R2 operations; rotate the
independent configuration marker **before** restoring. Restored rows and
old claims must not be relabeled into the new incarnation. Reinitialize
singleton only with the newly generated marker after consistency checks;
old links stay denied. Recovery is explicit offline owner-side decryption
of retained verified ciphertext using the account key and a reviewed
export/recovery process; currently no production archive recovery tool is
provided. Do not expose old rows by weakening the marker or automatically
delete uncertain-fenced R2 keys. If recovery of old shared data is a hard
production requirement, keep the pilot closed until an independently
verified recovery tool/procedure exists. Document and test backup/restore
responsibilities before opening to users beyond the pilot. Account
removals always follow the freeze/drain + durable revoke procedure above.
