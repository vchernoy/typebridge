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
its unexpired old capability eligible again. No automatic account deletion,
grants reactivation or plaintext removal is claimed by this checkpoint.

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
invitation policy, controlled restore/owner recovery/retention/deletion
and global abuse/cost budgets. Provision the independent incarnation
marker, apply the reviewed existing D1 migrations and confirm existing
bindings and rate limits, deploy the reviewed Worker with its gate off
then verify readiness without real content; activate only under the
operator-approved rollout order. A guest token cannot bypass either
gate. No new production resource is implied or authorized here.
See LIVE-SHARE-BOOT.md and LIVE-SHARE-LOCAL-PREVIEW.md.
