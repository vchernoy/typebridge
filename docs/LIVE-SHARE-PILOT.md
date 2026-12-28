#692 — real Live Share integration (disabled-by-default follow-up)

## Pinned production transport and invitation membership

The existing GitHub Pages app and API are the only production pair:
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

The Worker gate and independent incarnation remain off in production.
This first checkpoint addresses transport and guest admission only.
The ordinary editor integration, real cross-origin browser acceptance,
controlled restore/owner recovery/retention/deletion and global abuse
budget, separate authorized migration/configuration and rollout remain
requirements. See LIVE-SHARE-BOOT.md for detailed existing guardrails.
