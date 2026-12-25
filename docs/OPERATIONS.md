# Operations reference

Start with the [Docker Compose installation](../README.md#install-with-docker-compose). Run a single server process and keep `/data` on persistent storage. The operator owns DNS, TLS, the proxy, backups, upgrades and moderation.

## Configure

All settings are `REDROP_*` environment variables, loaded in
[`internal/config/config.go`](../internal/config/config.go). The essentials:

| Variable | Example |
|---|---|
| `REDROP_PUBLIC_URL` | `https://redrop.example.com` (dashboard and API) |
| `REDROP_CONTENT_URL` | `https://usercontent.example` (a separate registrable domain) |
| `REDROP_DATA_DIR` | `/data` |
| `REDROP_OIDC_PROVIDERS`, `REDROP_OIDC_<ID>_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET_FILE` | optional single sign-on |
| `REDROP_TRUSTED_PROXIES`, `REDROP_CLIENT_IP_HEADER`, `REDROP_TRUSTED_HOPS` | client IPs behind a reverse proxy (see [Client addresses](#client-addresses)) |
| `REDROP_INFO_BUTTON_DEFAULT` | `true` (default): show the info button (and the viewer frame for HTML) on artifacts without their own setting |
| `REDROP_API_DOCS` | `false` (default): `/api/docs`, the interactive API page, is off. It loads a third-party script without a pinned version and outside the dashboard's CSP, so enable it only on development servers. `/api/openapi.json` is always served |
| `REDROP_MARKETING_PAGE` | `false` (default): the bare content apex (`https://usercontent.example/`) shows a short neutral notice with `noindex,nofollow`, and its `robots.txt` disallows everything. `true` serves redrop's product landing page there instead, open to search engines: no robots meta or `X-Robots-Tag` on that page, a description, Open Graph tags and a canonical URL, a 1200x630 link preview image at `/__redrop/marketing/og-<hash>.png`, and an apex `robots.txt` that allows only `/`, `/__redrop/assets/`, `/__redrop/marketing/`, `/favicon.ico` and `/favicon.svg`. The page's live components show fictional fixtures and send nothing anywhere: its CSP has no `connect-src`, and a comment typed into its demo panel stays in the page. Artifact hosts keep `Disallow: /`, `noindex` and `X-Robots-Tag` either way, and the installers, `security.txt`, icons and the report link are unchanged. Leave it off unless the content domain should advertise redrop |
| `REDROP_CONTENT_MISS_BURST`, `REDROP_CONTENT_MISS_PER_MINUTE` | `30`, `5`: unknown or unavailable links a client may request (burst, then per minute) before getting `429` |
| `REDROP_FEEDBACK_BURST`, `REDROP_FEEDBACK_PER_MINUTE` | `5`, `1`: viewer comments a client may post (burst, then per minute) |
| `REDROP_FEEDBACK_MAX_PER_ARTIFACT` | `500`: comments one artifact keeps, open or resolved |
| `REDROP_REVIEW_BURST`, `REDROP_REVIEW_PER_MINUTE` | `10`, `30`: review responses and state reads a client network may make (burst, then per minute) |
| `REDROP_REVIEW_MAX_WAITS`, `REDROP_REVIEW_MAX_WAITS_PER_USER`, `REDROP_REVIEW_MAX_WAITS_PER_ARTIFACT` | `64`, `4`, `4`: owner long polls (`redrop review wait`) waiting at once on the server, per user (whichever token or session they use) and per review; more get `503 review_busy` with `Retry-After`. The smaller caps keep one user or one review from taking every slot |
| `REDROP_ABUSE_CONTACT` | unset (default): no `security.txt`. An email address, `mailto:` URI or `https://` URL; serves `/.well-known/security.txt` on the dashboard host and the content apex (see [Abuse handling](#abuse-handling)) |
| `REDROP_REPORTS_PER_HOUR` | `5`: abuse reports one client network may file per hour |
| `REDROP_REPORTS_MAX_OPEN`, `REDROP_REPORTS_MAX_OPEN_PER_ARTIFACT` | `1000`, `20`: open visitor reports in all, and on one artifact; past them reports are refused or dropped |
| `REDROP_NOTIFY_URL`, `REDROP_NOTIFY_TOKEN_FILE` | unset (default): no notifications. A webhook that gets a JSON POST for every new report and upload flag, with the file's token as `Authorization: Bearer` |
| `REDROP_LIVE_LEASE` | `60s` (15s to 10m): how long a `redrop watch` session's live reload lease lasts; the CLI renews it every third of that |
| `REDROP_LIVE_KEEPALIVE` | `20s` (1s to 29s): keep-alive interval of live reload streams; keep it under your proxies' idle timeout (Cloudflare: about 100 s) |
| `REDROP_LIVE_MAX_STREAMS`, `REDROP_LIVE_MAX_STREAMS_PER_ARTIFACT` | `1000`, `100`: open live reload streams on the server and per artifact (plus one quarter of the server cap per artifact owner, 32 watch leases per owner, and 16 per client network); beyond them viewers get no live reload |
| `REDROP_TUNNELS_PER_USER` | `3`: tunnels one user may have connected; `0` turns tunnels off |
| `REDROP_TUNNEL_ARTIFACTS_PER_USER` | `20`: tunnels one user may keep, connected or not, until deleted |
| `REDROP_TUNNEL_STREAMS`, `REDROP_TUNNEL_STREAMS_TOTAL` | `32`, `256`: open requests and WebSockets per tunnel, and across the server (each holds at most about 300 KB) |
| `REDROP_TUNNEL_MAX_REQUEST_SIZE`, `REDROP_TUNNEL_MAX_RESPONSE_SIZE` | `100MB`, `1GB`: one request or response body through a tunnel |
| `REDROP_TUNNEL_BYTES_PER_HOUR` | `2GB`: traffic per user, over all their tunnels, both ways, per hour |
| `REDROP_TUNNEL_RESPONSE_TIMEOUT`, `REDROP_TUNNEL_IDLE_TIMEOUT` | `90s`, `100s`: how long a request waits for a free slot, and then for the app to start answering; a request or WebSocket that moves no bytes is closed after the idle time |

## OIDC single sign-on

Register a confidential web client at your identity provider. For provider ID
`garden`, its callback is
`https://redrop.example.com/api/v1/auth/oidc/garden/callback`.
Add these environment settings to the Compose service and mount the secret
file read-only, readable by UID 65532:

```yaml
environment:
  REDROP_OIDC_PROVIDERS: garden
  REDROP_OIDC_GARDEN_LABEL: Garden SSO
  REDROP_OIDC_GARDEN_ISSUER: https://identity.example.com
  REDROP_OIDC_GARDEN_CLIENT_ID: redrop
  REDROP_OIDC_GARDEN_CLIENT_SECRET_FILE: /run/secrets/oidc-client-secret
volumes:
  - ./oidc-client-secret:/run/secrets/oidc-client-secret:ro
```

Default scopes are `openid profile email`; override with
`REDROP_OIDC_GARDEN_SCOPES`. Provider IDs are lowercased; their environment
prefix uppercases the ID and replaces hyphens with underscores.

Accounts remain invite-only. Link an identity explicitly from the account
page; matching an email address does not silently join accounts. Verify login,
identity linking and recovery before setting `REDROP_PASSWORD_LOGIN=false` or
`REDROP_ADMIN_REQUIRE_OIDC=true`. The latter makes admin endpoints require an
OIDC-authenticated session. Both settings require a configured provider.

## Storage limits and retention

| Variable | Default | Meaning |
| --- | --- | --- |
| `REDROP_MAX_VERSION_SIZE` | `500MB` | Maximum bytes in one version |
| `REDROP_MAX_TOTAL_SIZE` | `50GB` | Server storage budget |
| `REDROP_DEFAULT_QUOTA` | `10GB` | Quota assigned to new users |
| `REDROP_MAX_FILES` | `20000` | Files in one version |
| `REDROP_MAX_OPEN_UPLOADS` | `8` | Pending uploads per user |
| `REDROP_CHUNK_SIZE` | `32MiB` | Upload chunk size |
| `REDROP_DEFAULT_TTL` | `7d` | Expiry when the publisher omits it |
| `REDROP_MAX_TTL` | `never` | Maximum permitted TTL; `never` means unlimited |
| `REDROP_ALLOW_NEVER` | true when max TTL is unlimited | Whether publishers can disable expiry |
| `REDROP_KEEP_VERSIONS` | `0` | Versions to retain; zero keeps all |
| `REDROP_EXPIRED_RETENTION` | `72h` | Expired content retention before purge |
| `REDROP_VIEW_WINDOW_LIMITED` | `1h` | Access window for a consumed limited visit |
| `REDROP_VIEW_WINDOW_PASSWORD` | `12h` | Password access window |

Storage budgets do not replace filesystem monitoring. Leave headroom for
SQLite snapshots, pending uploads, logs and backups. Review retained versions
and per-user quotas before increasing the server cap.

## Health and readiness

The app origin answers two unauthenticated probes:

- `GET /healthz` is liveness: a plain `ok` while the process serves HTTP.
  The image's `HEALTHCHECK` (`redrop-server healthcheck`) uses it, so a
  passing health check does not mean the database or the data directory
  work.
- `GET /readyz` is readiness: it reads from the database and creates and
  removes a temporary file in `REDROP_DATA_DIR`, within 2 seconds. It
  answers `200` with `{"status":"ready"}`, or `503` with
  `{"status":"unavailable","check":"database"}` (or `"data_dir"`) naming the
  first check that failed or timed out. The response never carries the
  error; the server logs it at warning level as `not ready` with the check
  name. Probes that arrive while the checks run, or within a second after,
share that result, so the checks run at most about once a second.

Point a load balancer or orchestrator readiness probe at `/readyz`. The
runtime image has no shell or HTTP client, so probe it from outside the
container, for example from the host with the README's loopback port
mapping after an upgrade:

```sh
curl -fsS http://127.0.0.1:8080/readyz
```

## Backups, upgrade and rollback

The janitor writes a consistent SQLite snapshot in `/data/backups` daily and
keeps seven. These snapshots do not contain blobs or the signing secret, and
they are on the same disk. They are not disaster recovery by themselves.

A daily snapshot is for recovering from a damaged `redrop.db` against the
blob store as it is now. It is not a point-in-time restore: blob garbage
collection runs hourly and removes blobs no current file references (after a
one-hour grace), so an older snapshot can name versions whose blobs are
already gone. Those versions then fail to load. For point-in-time recovery,
restore a whole-data-directory backup, which keeps the database and blobs
consistent.

For a simple consistent full backup with a short outage:

1. Restrict the backup destination to the operator. It contains ordinary
   plaintext uploads and account state.
2. Stop writers with `docker compose stop redrop`.
3. Copy the complete volume with `docker compose cp redrop:/data ./backup-data`.
   Use a new destination for each backup; retain ownership and file modes.
4. Restart with `docker compose up -d` and check `docker compose ps`.
5. Copy the backup off-host, encrypt it and test restoring it into a separate
   disposable instance with the same pinned image and configuration.

Preserve `redrop.db`, any SQLite companion files, blobs, and `secret.key`.
If `REDROP_SECRET_FILE` points outside `/data`, back that file up separately.
Also preserve your Compose configuration and external secret files through a
private backup path. Encrypted content needs the recipient's full link or the
publisher's local `e2e-keys.json`; the server cannot reconstruct its key.

To upgrade, keep the old immutable image reference, take a full backup, change
`REDROP_IMAGE`, then run:

```sh
docker compose pull
docker compose up -d
docker compose ps
docker compose logs --tail=100 redrop
docker compose exec redrop redrop-server healthcheck
```

Check login, an existing shared link, an upload/update and any enabled mail,
OIDC or tunnel flows. Review migrations and release notes first. To roll back,
set the previous image reference and run `docker compose up -d`. Do not assume
every older binary can use a newer schema: releases from this one on refuse to
start on a database whose schema version is newer than they know ("database
schema version N is newer than this redrop supports"), and leave it untouched;
restore the pre-upgrade backup for them. If the release requires a data
restore, stop the server, preserve the failed-upgrade volume, and restore the
pre-upgrade backup into a separate volume before starting the previous image.
Never use `docker compose down -v` as an upgrade or rollback step.

### Rollback across migrations

Each schema migration is one file in `internal/store/migrations/`, and its
number is the database's `PRAGMA user_version`. Releases that refuse a newer
schema cannot run on a database a newer release migrated: restore the
whole-data-directory backup taken before the upgrade. Older releases without
that check start anyway and ignore what they do not know; the table says what
that costs, for operators who must run one.

| Version | Adds | An older binary on it |
| --- | --- | --- |
| 2 | `artifacts.info_button` | Ignores the per-artifact info button choice. |
| 3 | Viewer access to older versions, version high-water mark, public notes | Serves artifacts without the viewer choices; can reuse a deleted version's number. |
| 4 | `artifacts.admin_revoked` | Brings administrator-revoked artifacts back online. Delete or owner-revoke them first. |
| 5 | `users.totp_last_step` | Accepts a used authenticator code again within its window. |
| 6 | `uploads.materialized` | Loses unpacked-byte accounting for open uploads. |
| 7 | Viewer feedback | Closes and hides comments; they stay stored. |
| 8 | Abuse reports and audit log | Hides the abuse queue; revocations and suspensions made from it stay. |
| 9 | End-to-end encryption markers | Serves encrypted artifacts as opaque ciphertext bundles; stops refusing plaintext for encrypted artifacts. |
| 10 | Outbound mail queue, bounces, alert state | Stops sending mail; queued messages wait for the newer binary. |
| 11 | `artifacts.browse_files` | Ignores the code browser switch. |
| 12 | Review rounds, events and resolutions | Serves review links as plain bundles of their two files. Never point an older writable server at open review rounds. |
| 13 | `artifacts.kind` (plain, e2e, review, tunnel), backfilled from each artifact's versions | Sees tunnels created on 13 or later, which have no version row, as empty artifacts: they serve nothing, cannot reconnect and stop counting against the tunnel limit. Tunnels created earlier keep working. Artifacts the older binary creates get the column default `kind = 'plain'`, and migration 13 does not run again to correct them, so restore the pre-upgrade backup instead of running an older binary on it. |

## Email

Mail is off unless `REDROP_SMTP_ADDR` is set. Manual invite links and the
webhook keep working without it. With mail configured, **Administration →
Invites** has an optional email field, delivery status, and **Send again**.
The recipient sees the invite's note, inviter, and expiry.

An emailed invite's link is only in the email. The server mints it when it
sends, and stores it only as a hash, like every other one-time link, so a
backup of the data directory holds no working invite. The dashboard and
`redrop-server invite --email` therefore show no link for an emailed invite.
Every send replaces the link: after **Send again**, or an automatic retry, only
the newest email works. To share a link by hand, leave the email field empty.

| Variable | Default / meaning |
|---|---|
| `REDROP_SMTP_ADDR` | Unset, mail off. Relay `host:port`, for example `smtp.example.com:587` |
| `REDROP_SMTP_TLS` | `starttls`, required and never downgraded. `implicit` uses TLS from connection start, typically on port 465 |
| `REDROP_SMTP_USERNAME` | Optional relay login; needs a password file |
| `REDROP_SMTP_PASSWORD_FILE` | Path to a non-empty single-line password file. No direct password environment variable |
| `REDROP_SMTP_CA_FILE` | Optional PEM file containing a private CA. Extends system trust; hostname and certificate verification remain enabled |
| `REDROP_MAIL_FROM` | Required with SMTP. Bare address or display name, such as `Redrop <share@example.com>` |
| `REDROP_NOTIFY_EMAIL` | Comma-separated report-alert recipients, up to 16 distinct bare addresses. Ignored while mail is off |
| `REDROP_NOTIFY_EMAIL_INTERVAL` | `10m`, between `1s` and `24h`. Minimum interval per alert recipient, including delivery retries |
| `REDROP_SMTP_INSECURE_ALLOW_PLAIN` | `false`. Allows `REDROP_SMTP_TLS=plain` only for disposable test relays; never use in production |

Mount a private CA and password file read-only in your Docker Compose service.
For example, add these settings and mounts to the existing service:

```yaml
environment:
  REDROP_SMTP_ADDR: smtp.example.com:587
  REDROP_SMTP_TLS: starttls
  REDROP_SMTP_CA_FILE: /run/secrets/smtp-ca.pem
  REDROP_SMTP_USERNAME: redrop
  REDROP_SMTP_PASSWORD_FILE: /run/secrets/smtp-password
  REDROP_MAIL_FROM: 'Redrop <share@example.com>'
  REDROP_NOTIFY_EMAIL: ops@example.com
volumes:
  - ./smtp-ca.pem:/run/secrets/smtp-ca.pem:ro
  - ./smtp-password:/run/secrets/smtp-password:ro
```

Make the password readable only by the service identity. Do not commit it or
bake it into an image. Restart with `docker compose up -d`, then test the relay
without touching the application database:

```sh
docker compose exec redrop redrop-server mail-test --to ops@example.com
```

The command reports SMTP acceptance or a safe stage/status failure. Acceptance
is not proof of final inbox delivery. The operator owns relay reachability,
certificate renewal, sender-domain authentication, and relay-side delivery logs.
Use `docker compose logs redrop` for queue outcomes and the Invites page for
recipient-specific failures. SMTP replies, credentials, recipient addresses,
and one-time links do not appear in redrop's delivery logs.

`redrop-server invite --email recipient@example.com --note 'Welcome'` works
offline, queues the email, and prints the invite ID. The serving process
sends it on its next queue check, within one minute. It does not start another
worker against the live database. Admin sends are limited to 10 per hour per
administrator and 60 per hour globally, across restarts and resends. The queue
accepts at most 128 pending messages; refusals leave no orphan invite.

Report alerts batch new visitor reports and upload flags, listing report IDs,
categories, and times with a link to the moderation queue. They never contain
artifact content, reporter text, contact information, or reported URLs. The
first digest waits one interval; reports predating the first configuration of
an address are not mailed. Large backlogs drain in batches of 200 without
skipping reports. The existing webhook still fires immediately.

Delivery uses a 30-second timeout and at most four attempts. Transient failures
retry after 1, 5 and 30 minutes, but never past the invite's expiry. Alert
retries wait at least the configured interval. Permanent SMTP failures are not
retried automatically.

A permanent mailbox refusal (a 5xx answer to RCPT with an enhanced status of
`5.1.x` or `5.2.x`, such as `550 5.1.1`) also suppresses later sends to that
address. A bare `550` without an enhanced status, and authentication, sender
or relay-policy failures, fail the message without suppressing the address.
Later asynchronous delivery-status notifications are not processed. While an
address is suppressed, invites to it are refused and its report digests are
held; the log says so once, naming the recipient's position in
`REDROP_NOTIFY_EMAIL`. Once the mailbox or relay is fixed, clear it:

```sh
docker compose exec redrop redrop-server mail-unbounce person@example.com
```

Back up the full data directory before upgrading, as usual. Migration 10 adds
mail state. Stored invite emails have no body and no token, so no backup holds
a working invite link; digests hold no secret. Send status survives restarts.
Delivery is at least once: a process crash after SMTP accepts a message but
before SQLite records success sends the email again on restart, with a new
link, and the first email's link stops working. If that crash hits the last
of the four attempts, the email is not sent again: the invite shows as failed
("interrupted at the retry limit; use Send again"), and the email that went out
keeps a working link. After **Send again**, the old link is refused, including
for a recipient who was submitting the signup form at that moment.

Rollback the image through the existing Docker Compose workflow. Older binaries
ignore the added column and mail tables, so manual links and links in emails
already sent keep working, but queued emails stop sending. An invite whose
email was still queued has no working link at all, because its link is only
minted when the email is sent. The older binary still lists it as open until
it expires. Revoke invites whose email was still queued and create link-only
invites for them, or re-upgrade to send them. Preserve the database for a later
upgrade; do not reset volumes or downgrade the schema.

## Abuse handling

One phishing page can get the whole content domain flagged by Safe Browsing,
which breaks every link. redrop gives you the pieces to catch that early;
[DESIGN.md](DESIGN.md#abuse-handling) has the details and threat model.

- **Register the content domain in [Google Search Console](https://search.google.com/search-console)**
  (a Domain property covers the apex and every artifact subdomain), and the
  dashboard's domain too. Safe Browsing then tells you about a flagged page
  before your visitors see a warning.
- **Set `REDROP_ABUSE_CONTACT`** to an address someone reads. It appears in
  `/.well-known/security.txt` on both hosts, next to the report form.
- **Reports.** Gate pages, the info panel and the content apex link to
  `/report` on the dashboard host. Anyone can report a link there, without an
  account. Reports land in **Administration → Reports**, where you can
  resolve or dismiss them, revoke the artifact (its owner can't undo that), or
  suspend the owner (the account is disabled and all of its artifacts are
  revoked). Every action is recorded in the report's history. Nothing happens
  without an administrator: a report never takes a link down by itself.
- **Upload checks.** A published page with a password form that posts to
  another site, and executables in a bundle or shared as a file, are flagged
  in the same queue. They are only flagged: the content is published and
  served unchanged.
- **Notifications.** With `REDROP_NOTIFY_URL`, each new report or flag POSTs
  `{"level":"warning","title":"…","message":"…","key":"…"}`. The message has
  the category, artifact ID and owner only, never the reporter's text.

## Reverse proxy and client addresses

The dashboard host and the content domain both go to the same server. Artifact
links come in two formats: four words (`amber-otter-quilt-river`, current) and
26 base32 characters (older links, still valid). The content router must accept
both. As a regex on the example domain:

```text
^([a-z2-7]{26}|[a-z]{3,9}(-[a-z]{3,9}){3})\.usercontent\.example$
```

With Traefik v3 labels, plus the apex for the landing page and installers:

```yaml
traefik.http.routers.redrop-content.rule: >-
  Host(`usercontent.example`) ||
  HostRegexp(`^([a-z2-7]{26}|[a-z]{3,9}(-[a-z]{3,9}){3})\.usercontent\.example$`)
```

Update this rule **before** deploying a version that mints word links; a rule
that only matches the 26-character format sends new links nowhere. The content
domain needs a wildcard DNS record and certificate (`*.usercontent.example`).

Live reload streams (`/__redrop/live`, `text/event-stream`) stay open while
`redrop watch` runs. Proxies must pass them unbuffered (Traefik and Cloudflare
do; redrop also sends `X-Accel-Buffering: no`) and must not close a
connection that is idle for less than `REDROP_LIVE_KEEPALIVE`.

Tunnels need WebSockets on both hosts: `redrop tunnel` connects to
`/api/v1/tunnels/{id}/connect` on the dashboard host, and visitors' own
WebSockets (hot reload) reach tunnel links on the content domain. Traefik and
Cloudflare pass them without extra settings. The CLI and server ping every 30
seconds, under Cloudflare's 100-second idle limit.
### Client addresses

Sign-in, link lookups, artifact passwords and link misses are limited per
client. Behind a reverse proxy, redrop reads the client address from
`REDROP_CLIENT_IP_HEADER` (default `X-Forwarded-For`), but only on requests
whose socket peer is in `REDROP_TRUSTED_PROXIES`.

- **`REDROP_TRUSTED_HOPS=N`** (default `0`): the client is the
  `X-Forwarded-For` entry exactly N positions from the right, counting the
  rightmost as 1. Set N to the number of proxies that append to the header
  on the way in. Anything a client writes into the header sits further left
  and is never read. A header with fewer than N entries gives its leftmost
  entry; an entry that is not an IP address gives the socket peer. Only the
  socket peer is checked against `REDROP_TRUSTED_PROXIES`, so list just the
  proxy redrop receives requests from.
- **Cloudflare in front of Traefik**, origin reachable directly:

  ```sh
  REDROP_TRUSTED_PROXIES=192.0.2.10/32   # Traefik, as redrop sees it
  REDROP_TRUSTED_HOPS=2                  # Cloudflare appends, then Traefik
  ```

  Traefik's entry point must trust Cloudflare's published ranges
  (`forwardedHeaders.trustedIPs`) and keep `notAppendXForwardedFor` off
  (the default); Cloudflare's "Remove visitor IP headers" transform must be
  off. A visitor then resolves to their own address, every Cloudflare Worker
  to Cloudflare's Worker egress address (one bucket for all Workers), and a
  request sent to Traefik directly to its real source address, because
  Traefik replaces the header from untrusted sources.
- **`REDROP_TRUSTED_HOPS=0`** walks the header from the right and skips
  every trusted entry, which suits a reverse proxy alone. Never list a
  whole CDN's ranges for it: a CDN worker sends requests from inside those
  ranges with any `X-Forwarded-For` it likes, the walk skips the worker and
  the CDN edge, and every limit sees whatever address the worker chose. In
  this mode the server logs a warning at startup when
  `REDROP_TRUSTED_PROXIES` has a range wider than a /24 (IPv4) or a /48
  (IPv6).
- **`REDROP_CLIENT_IP_HEADER=CF-Connecting-IP`** is safe only when the
  origin is reachable through Cloudflare alone (a firewall that admits only
  Cloudflare's ranges, or Authenticated Origin Pulls); otherwise anyone who
  reaches the reverse proxy directly can send their own
  `CF-Connecting-IP`.
