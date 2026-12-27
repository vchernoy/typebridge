# Live Share state research (#692)

This is an executable proposal, not a feature or a server authorization mechanism.
No browser bundle, account route, persistence path or sharing settings import it.

## Accepted first workflow

- Start a separate live working version of a document; keep its private original unchanged until the owner explicitly saves back, checking the original revision.
- One active anonymous sharing capability with a chosen View or Edit role. Anyone holding it may use that role without signing in. Revocation disables the link for everyone; a replacement must use a fresh secret and encryption key/epoch. Account-based individual/group invitations are deferred.
- A document ID is stable while its saved revisions advance. Each tab chooses Edit or Rendered independently. A permitted editor may open both modes in different tabs.
- Check for changes about every two seconds while visible/online, with one in-flight request per tab. Fetch a changed revision only; pause or cancel background/offline work. No per-keystroke synchronization.
- Clean views and editors adopt newer saved revisions. A dirty editor retains its draft and a pending remote revision; it must resolve the conflict explicitly. Never silently replace unsaved text. Reader Calc inputs are per tab, not collaborative source.
- Save Back is explicit, owner-only and checked against the original document's revision; it is not modeled here. Neither current snapshot links nor private account storage changes.

## Model and limits

`live-share-state.ts` models pure tab and revision transitions, including stale poll responses,
dirty drafts, own-save completion while typing, and a role/epoch fence after revoke/reissue.
Tests live in `tests/live-share-research.test.ts` and run in the normal Vitest suite.
The role in the model is only a **synthetic pre-authorized role**, not proof of authentication.
The synthetic share starts with a uniqueness ledger containing its initial commit ID; every save
and reissue rejects all previously issued IDs, even across epochs. Production must enforce
uniqueness atomically with the authenticated CAS, not copy the growing in-memory set literally.
The model conservatively treats any edit as dirty, even a return to the original text; explicit
discard/no-op UX and in-flight save reconciliation remain design work.
The model does not implement transport, encryption, capability parsing, time/expiry, revision storage,
history restoration, browser or account Save Back. Those remain integration and threat-model work.

Before considering any production wiring, require an atomic authenticated compare-and-set,
token/role/expiry checks, a restore-generation fence, encryption key lifecycle and fresh reissue,
scope isolation, limits and orphan cleanup, no-store and secure headers, conflicts/recovery and
real browser tests across two independent profiles plus an Edit and Rendered window in one profile.
Existing snapshot and account semantics must remain unchanged. The proposed implementation slices,
synthetic SQLite/WebCrypto and ActiveMD models, and user-approved decisions are recorded in
[#692](https://github.com/vchernoy/typebridge/issues/692).
