# Deploying the short-link API

The short-link API ([#425](https://github.com/vchernoy/typebridge/issues/425)) is a Cloudflare Worker in [`server/`](../server). It stores encrypted documents and never sees their keys. The app itself stays on GitHub Pages at `https://typebridge.net/`; only the API runs on Cloudflare, at `https://api.typebridge.net/api/v1`.

The Cloudflare free plan is enough: Workers, D1 (the metadata table), R2 (the encrypted blobs) and rate limiting.

## What the API does

| Request | Who | Result |
|---|---|---|
| `POST /api/v1/s?expires=<days>\|never`, body: the encrypted blob | anyone; `never` and other day counts only for the owner (owner key, or a signed-in user on the owner plan) | `201 {id, deleteToken, expiresAt}` |
| `GET /api/v1/s/<id>` | anyone with the id | `200` with the blob; `404` unknown; `410` expired |
| `DELETE /api/v1/s/<id>` with `X-Delete-Token` | the creator, or the owner key | `204`; `403` otherwise |
| `DELETE /api/v1/s/<id>/preview` with `X-Delete-Token` | the creator, or the owner key | `204`, also when there is no preview; the link keeps working; `403` otherwise |
| `PATCH /api/v1/s/<id>?expires=<days>\|never` | the owner only (owner key, or a signed-in user on the owner plan) | `200 {expiresAt}` |

- **Expiry.** Each blob gets a fixed expiry when it is created, and changing the settings later never changes existing blobs.
  - Anyone may choose one of `FREE_EXPIRY_DAYS` (default `1,3,7`); a request without `expires` gets `DEFAULT_EXPIRY_DAYS` (default `3`).
  - Raise the limits, for example to `FREE_EXPIRY_DAYS = "3,30,90"`, by editing [`server/wrangler.toml`](../server/wrangler.toml) and deploying again; no code change is needed.
  - Expired blobs stop being served at once, and an hourly cron job deletes them (up to 5,000 per run, within D1's per-invocation query limit).
- **Owner key.** Requests with `Authorization: Bearer <owner key>` may choose `never` or any number of days, may change the expiry of an existing blob, may delete any blob, and skip the rate limits. The Worker keeps only the key's SHA-256 hash.
- **Owner plan ([#435](https://github.com/vchernoy/typebridge/issues/435)).** With sign-in on, a session token of a user listed in `ACCOUNT_UNLIMITED_USERS` may also create links with `never` or any number of days and change an existing link's expiry, so the owner needs no owner key while signed in. A free-plan user's token gets only the free choices. The link records only that the owner made it, never the user id. The app sends the token only for an expiry beyond the free ones or a public preview, so other free links stay anonymous even when signed in. `GET /api/v1/me` returns `{userId, plan, shortLinkExpiries}`; `plan` is `owner` or `free` for now. Paid plans later change only where the plan comes from (`server/src/plans.ts`).
- **Size.** At most `MAX_BLOB_BYTES` (default 36,029): 36,000 compressed bytes, the long-link budget, plus the version byte, IV and authentication tag.
- **Rate limits.** 10 uploads and 120 reads per minute per IPv4 address or IPv6 /64 network; see `[[ratelimits]]` in `wrangler.toml`.
- **Daily total.** At most `ANONYMOUS_LINKS_PER_DAY` links (default 1,000) and `ANONYMOUS_BYTES_PER_DAY` bytes (default 209,715,200, which is 200 MB) may be made without an account in one UTC day, all addresses together. After that the API answers `503 {error: "daily_limit"}` until the next UTC day, and the Share dialog says "Short links are busy today. Use a full link instead."
  - Only requests without `Authorization` count. The app sends free links without it, also for signed-in people, so those count too. It sends it with a saved owner key, and for signed-in people with a public preview; those links don't count.
  - An upload counts after all other checks, so one that is refused for its rate limit, size, format or expiry does not count. An upload that then fails in storage stays counted, and so does a link that is deleted later.
  - The check and the count are one D1 statement, so uploads that arrive together cannot pass the total.
  - With the default `MAX_BLOB_BYTES`, 1,000 links are at most 36 MB, so the limit in bytes matters only after one of the other two settings is raised. `0` in either setting turns off links without an account.
  - Totals are in the table `anonymous_link_totals`, one row per day. Old rows are kept: they are small, and they help to choose the settings. To see them: `npx wrangler@4 d1 execute typebridge-short-links --remote --command "SELECT * FROM anonymous_link_totals ORDER BY day DESC LIMIT 30"`.
- **Browsers.** Only `https://typebridge.net` (`ALLOWED_ORIGIN`) may call the API from a page; other sites get `403`.

## One-time setup

You need a Cloudflare account and the ability to change `typebridge.net`'s nameservers at its registrar. Run the commands from the `server/` directory. `npx wrangler@4 login` opens a browser to sign in.

1. **Move `typebridge.net` DNS to Cloudflare.**
   - In the Cloudflare dashboard, choose **Add a domain**, enter `typebridge.net` and pick the Free plan.
   - Check that the imported records include GitHub Pages: `A` records `185.199.108.153`, `185.199.109.153`, `185.199.110.153` and `185.199.111.153` (and the matching `AAAA` records, if you use them) for `typebridge.net`, plus `www` if you use it.
   - Set those records to **DNS only** (grey cloud). GitHub Pages keeps issuing the site's certificate itself, and the site keeps working as before.
   - Change the nameservers at the registrar to the two Cloudflare gives you, and wait until Cloudflare shows the domain as **Active**.
2. **Create the database and the bucket.**

   ```sh
   cd server
   npx wrangler@4 login
   npx wrangler@4 d1 create typebridge-short-links
   npx wrangler@4 r2 bucket create typebridge-short-links
   ```

   Copy the `database_id` printed by `d1 create` into `server/wrangler.toml` (already done for typebridge.net's database). Keep the binding named `DB`: the snippet `d1 create` prints uses a different name, which the Worker does not read.
3. **Create the tables.**

   ```sh
   npx wrangler@4 d1 migrations apply typebridge-short-links --remote
   ```

4. **Make your owner key.** Generate it on your own computer and keep it in your password manager. Only its hash goes to Cloudflare:

   ```sh
   KEY=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')
   echo "$KEY"                          # save this in your password manager
   printf %s "$KEY" | sha256sum | cut -d' ' -f1 | npx wrangler@4 secret put OWNER_KEY_SHA256
   unset KEY
   ```

   On macOS use `shasum -a 256` instead of `sha256sum`.
5. **Deploy.**

   ```sh
   npx wrangler@4 deploy
   ```

   This also creates `api.typebridge.net` (the `custom_domain` route) with its certificate.
6. **Check it.**

   ```sh
   curl -i https://api.typebridge.net/api/v1/s/AAAAAAAAAA      # 404 {"error":"not_found"}
   ```
7. **Turn on a Cloudflare budget alert.** In the dashboard, open **Manage Account → Billing → Billable Usage → Create budget alert**, and give an amount and your email address. Cloudflare then writes to you once in a billing period, when the account's usage has cost that much. The daily total above covers only links made without an account; the alert covers everything that the account pays for by use. It doesn't stop anything, and [only pay-as-you-go accounts have it](https://developers.cloudflare.com/billing/manage/budget-alerts/). Without it, look at the usage of Workers, D1 and R2 in the dashboard from time to time.

Once the API answers, the app's Short link action is enabled by building with `VITE_SHORT_LINK_API=https://api.typebridge.net/api/v1`; the Pages build in `.github/workflows/ci.yml` (the `quality` job) sets it. Without it, the Share dialog has no Short link section and the app never calls the API.

## Later changes

- **New settings.** Edit `[vars]` in `wrangler.toml`, then run `npx wrangler@4 deploy`.
- **Daily total for links without an account.** Apply `server/migrations/0006_anonymous_link_totals.sql` with the `d1 migrations apply` command from step 3, **before** `npx wrangler@4 deploy`. The older Worker does not use the new table, so applying it early changes nothing. If the Worker is deployed first, links without an account cannot be made until the table exists; opening and deleting links, and links of the owner, work meanwhile. The site and the Worker can be updated in either order: an older site says "The short link could not be made right now" when the total is used up. Turn on a budget alert too (step 7), if there is none.
- **New owner key** (for example, if the old one leaked). Repeat step 4 and deploy. The old key stops working at once; existing links keep their expiry.
- **Link previews (#514).** Apply `server/migrations/0003_link_previews.sql` with the `d1 migrations apply` command from step 3, then `npx wrangler@4 deploy`, **before** the site build that offers *Show title in link previews* goes live. Links without a preview work either way; one with a preview fails to upload until the columns exist. The Worker then also answers `GET https://api.typebridge.net/p/<id>` with the preview page.
- **Link preview cards (#514 step 2).** No migration: the card image goes to R2 as `p/<id>.png`. Deploy the Worker (`npx wrangler@4 deploy`) before the site build that uploads cards. Until then the upload fails quietly and sites show the generic image.
- **Preview cards of deleted links (#514).** Deploy the Worker (`npx wrangler@4 deploy`); no migration or new binding. A card upload that is still running when its link is deleted or expires no longer leaves the image behind: the upload removes it, and the hourly cleanup removes it if the upload was cut off. Unfinished uploads are recorded in the `account_orphans` table that migration `0002_accounts.sql` created. Images left behind before this deploy are not found by the cleanup. `GET /p/<id>/og.png` never serves them, because their link is gone; to remove them, delete the `p/<id>.png` objects in the R2 bucket whose id has no row in `blobs`.
- **Removing a preview (#514).** Deploy the Worker (`npx wrangler@4 deploy`) before the site build that offers **Remove preview** (in Documents → Shared by me); no migration or new binding. With an older Worker the button only reports that the preview could not be removed, and an older site does not use the new route. If R2 cannot delete the card image, the preview is still gone from `/p/<id>`, and the hourly cleanup deletes the image later (from the `account_orphans` table, like unfinished uploads).
- **Taking down a reported preview.** `curl -X DELETE -H "Authorization: Bearer <owner key>" https://api.typebridge.net/api/v1/s/<id>/preview` removes the public title, description and image, and keeps the link.
- **Taking down a reported link.** `curl -X DELETE -H "Authorization: Bearer <owner key>" https://api.typebridge.net/api/v1/s/<id>`.

## Sign-in (optional, #435)

The Worker can also verify sign-in for the coming account features ([#435](https://github.com/vchernoy/typebridge/issues/435)). It is off while `AUTH_ISSUER` is empty, and then `/api/v1/me` answers `404`.

- `AUTH_ISSUER`: the session-token issuer. For Clerk this is the Frontend API URL from the Clerk dashboard (API keys), for example `https://clerk.typebridge.net`.
- `AUTH_ALLOWED_USERS`: the comma-separated user ids allowed in while sign-in is invite-only (Clerk ids look like `user_…`).
- `AUTH_AUTHORIZED_PARTIES` (optional): the app origins that may present tokens. It defaults to `ALLOWED_ORIGIN`.

`GET /api/v1/me` with `Authorization: Bearer <session token>` answers:
- `200 {userId}` for an invited user;
- `401` when the token is missing, invalid or expired;
- `403` when the user is not invited.

Tokens must be RS256 and are checked against the issuer's published keys, which are cached for an hour. They must also be Clerk **session** tokens for this app ([#448](https://github.com/vchernoy/typebridge/issues/448)): `azp` must be one of `AUTH_AUTHORIZED_PARTIES`, and `sid` (the session id) must be present. Other tokens from the same Clerk instance, such as custom JWT templates, lack `sid` and are refused with `401`. After deploying this check, sign in once on the site and save a document to the account; if that fails with an expired sign-in, deploy the previous Worker version and report it on #448.

### Clerk (the sign-in service)

TypeBridge uses its own Clerk application, separate from other projects.

- **In the Clerk dashboard:** turn on Email with a verification code. Set **Configure → Access mode** to **Invite-only**, so only people you add can sign in. Then add yourself under **Users**. In a development instance, also turn off **Developer → Settings → Test mode**, which otherwise lets any `+clerk_test` address sign up with a fixed code.
- **In `server/wrangler.toml`:** `AUTH_ISSUER` is the application's Frontend API URL. Put your Clerk user id (`user_…`) in `AUTH_ALLOWED_USERS`, and in `ACCOUNT_UNLIMITED_USERS` for the owner plan (no quota, and links that never expire), then run `npx wrangler@4 deploy`.
- **In the app:** the Pages build sets `VITE_ACCOUNT_API` and `VITE_ACCOUNT_SIGN_IN=clerk:<publishable key>` in `.github/workflows/ci.yml`. The publishable key is public.
- **What the page loads and sends:** the page loads the Clerk library only when someone chooses Settings → Account → Sign in. That copy comes from this site's own bundle, without Clerk's remotely hosted code, and with Clerk's telemetry off. Sign-in asks for an email address and then the emailed code, in TypeBridge's own dialogs. Only Clerk receives them.
- **Development and production keys:** a development instance (`pk_test_…`, Frontend API on `*.clerk.accounts.dev`) works for trying it out. The public site uses the production instance: `typebridge.net` is its domain, its DNS records are in Cloudflare as **DNS only**, `AUTH_ISSUER` is `https://clerk.typebridge.net` and the Pages build uses its `pk_live_…` key. In the production instance, sign-in is by email code only (password, passkeys and other methods off) and **Access mode** is **Invite-only**. Users are not copied between instances.
- **Moving to another Clerk instance:** each user gets a new id there, and account data is stored under the Clerk user id. Short links are not tied to a user and are unaffected; account encryption does not use the user id, so the data can be moved. Back up D1, then move the rows (replace `OLD` and `NEW`), then deploy the Worker with the new `AUTH_ISSUER` and ids, then the site with the new key:

  ```sh
  npx wrangler@4 d1 export typebridge-short-links --remote --output backup.sql
  npx wrangler@4 d1 execute typebridge-short-links --remote --command "
  UPDATE account_keys SET user_id = 'NEW' WHERE user_id = 'OLD';
  UPDATE account_key_tombstones SET user_id = 'NEW' WHERE user_id = 'OLD';
  UPDATE account_docs SET owner_id = 'NEW' WHERE owner_id = 'OLD';
  UPDATE account_tombstones SET owner_id = 'NEW' WHERE owner_id = 'OLD';"
  ```

  Stored objects in R2 keep their old paths; the database rows point to them, so nothing in R2 moves.

### Encrypted account storage

With sign-in on, invited users can also keep encrypted documents under `/api/v1/account/`. The browser encrypts each document with its own key, wraps that key with the user's master key, and stores the master key only wrapped by the user's unlock methods (a recovery code, a passkey or, in older accounts, a passphrase). The server never sees any of these keys or the text. In the browser the master key cannot be exported, so adding a passkey asks for the recovery code once, and replacing one asks for the recovery code or the current passkey ([#448](https://github.com/vchernoy/typebridge/issues/448)).

This encryption does not hide all account metadata: the service sees account/document associations, stored encrypted sizes, revision numbers and server-recorded save times ([#665](https://github.com/vchernoy/typebridge/issues/665)). It needs them for access checks, quotas, conflicting-save checks and listing documents. Stored size includes the encrypted content, wrapped document key and encrypted title, rather than counting plaintext characters.

- `ACCOUNT_QUOTA_BYTES`: the stored bytes allowed per user (default 10 MB).
- `ACCOUNT_MAX_DOC_BYTES`: the largest single document (default 4 MB).
- `ACCOUNT_DOCUMENT_LIMIT`: how many documents a user may have at once (default 2,000). Deleting one makes room for another. See below.
- `ACCOUNT_UNLIMITED_USERS`: comma-separated user ids on the owner plan: no quota, document limit or account rate limit, and short links of any expiry while signed in. Usually only your own.

The tables come from `server/migrations/0002_accounts.sql`; run the `d1 migrations apply` command from step 3 again after updating. Writes are compare-and-set on a revision number, so two devices never silently overwrite each other: a stale write gets `409 {error: "conflict", revision}`. A save always writes revision `base + 1`, the revision the browser sealed it for; a deleted document is created again from the revision it was deleted at, which a conflict names as `deletedRevision`. The site adds `keepDeleted=1` to every save that is not a choice to save a deleted document again; such a write is a conflict instead ([#616](https://github.com/vchernoy/typebridge/issues/616)). There is no migration, and the Worker and the site can be updated in either order: until the Worker is deployed it ignores the parameter and behaves as before, and older sites, which never send it, keep working. A revision number alone does not name a stored revision once the database has been restored from a backup: saves after the restore reach the same numbers again with other text. So `GET` returns a `fingerprint` of the exact stored revision (a hash of its never-reused R2 object key), and the site sends `fence=<fingerprint>` with a save from a revision it read or wrote; the write then replaces only that stored revision, otherwise it is `409 {error: "conflict", revision, fingerprint}` naming the current one ([#662](https://github.com/vchernoy/typebridge/issues/662)). `fence=new` asks for the new fingerprint without a fence (a new document, or a link made before fingerprints). Writes with either get `fingerprint` back. This also needs no migration and the two can be updated in either order: an older Worker ignores `fence` and returns no fingerprint, so the site keeps today's revision-only check, and older sites never send it. Wrapped master keys work the same way: each carries the browser's random id for the master key, every unlock method of a user must wrap the same key (so a replacement cannot switch keys), and replacing one is compare-and-set on its version, so two devices setting up an account at once cannot leave wrappers of different keys. Replacing the master key (**New recovery code…**, [#447](https://github.com/vchernoy/typebridge/issues/447)) is `POST /api/v1/account/rotate`: the browser wraps every live document's key again with a new master key and sends them with the new recovery code's wrapper; one D1 `batch` (a transaction) rewraps the document keys, switches the recovery code to the new key id and deletes the other unlock methods, only if the old key id is still the account's and the list names every live document at its current revision. Otherwise nothing changes and the browser lists again. It is refused (`409 live_share_present`) while the account has Live Share copies or history. Document writes and deletes check the account's key id in the same statement as the write, so a save sealed with the old key cannot land after a rotation. The site's **New recovery code…** needs this route, so deploy the Worker before the site; there is no migration. The quota is checked in the same statement as the write, so two saves at once cannot pass it together. An R2 object a document no longer needs is recorded until R2 confirms its removal, and the hourly cleanup retries failed deletes.

**Limits per user ([#448](https://github.com/vchernoy/typebridge/issues/448)).**

- **Documents.** The server keeps the last revision of every deleted document, so a device that still holds the old one cannot overwrite a new one. Those records are never removed. Two limits follow from that:
  - **Live documents:** at most `ACCOUNT_DOCUMENT_LIMIT`. Deleting one makes room for one ([#593](https://github.com/vchernoy/typebridge/issues/593)). Creating a deleted document again needs room like a new one.
  - **Live and deleted together:** at most five times that, so that creating and deleting in a loop cannot fill the database. Deleting does not help there, but a deleted document can still be created again.

  At a limit the save gets `403 {error: "document_limit", documentLimit}`; for the second limit `documentLimit` is the larger number and the answer also has `deletedIncluded: true`. A new document that meets both limits gets the second. Documents in the account can still be read, saved and deleted, also when the limit is lowered below what someone already has. Both checks are part of the same statement as the write.
- **Requests.** `ACCOUNT_LIMITER` in `wrangler.toml` allows 60 account requests a minute per signed-in user, counted by user id, not IP address; more get `429 {error: "rate_limited"}`. Cloudflare counts per location and approximately. `GET /api/v1/me` is not counted.
- **Deploying them.** Run `npx wrangler@4 deploy` with the updated `wrangler.toml`; that also creates the rate-limit binding. There is no migration. Without the binding, account requests are not limited; without the variable, the document limit is the default. The Worker and the site can be updated in either order: an older site shows its general "could not be reached" message for the new errors.

## Privacy

- Short-link payloads are stored encrypted, alongside their id, size, creation and expiry times, delete-token hash, and whether the owner created the link (with the owner key or signed in on the owner plan; not which user). Enabling **Show title in link previews** additionally stores the preview title, description and card image unencrypted and makes them public ([sharing](SHARING.md#link-previews)). Account documents also store wrapped document keys and authenticated ownership metadata, as described in the account sections above.
- For links made without an account, the server also keeps one total per UTC day: how many links, and how many bytes. It names no link, address or person.
- The decryption key is in the link's fragment, which browsers never send to any server. The Worker never logs request bodies, tokens or keys.
- Cloudflare's own request logs may record IP addresses and paths such as `/api/v1/s/<id>`. They never contain the key.
