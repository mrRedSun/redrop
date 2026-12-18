# redrop

Self-hosted sharing for agent-made reports, pages, sites, files, and running apps.

![The redrop dashboard with a seeded collection of reports, files, protected links and a live tunnel](docs/images/artifacts-light.png)

An agent can generate a useful HTML report in seconds. Getting that report to
someone else should take one command, not a deployment project. redrop gives it
a link, keeps revisions on that link, and lets the recipient send feedback.

Run one Go server with its dashboard embedded. Publish with the CLI from Linux,
macOS, or Windows, or drop a file or folder on the dashboard. Recipients need a
browser, not an account. Publishing is invite-only, with built-in accounts,
optional TOTP, and OIDC single sign-on.

See [GitHub Releases](https://github.com/mrRedSun/redrop/releases) for versioned
releases and the [changelog](CHANGELOG.md) for changes.

[Install](#install-with-docker-compose) · [CLI](#share-from-an-agent-or-terminal) ·
[Security](#security-model) · [Contributing](CONTRIBUTING.md)

## What you can share

### Reports and sites, without changing the files

HTML runs on its own origin, separate from the dashboard. A directory becomes a
static site. Markdown becomes a styled document with its original available for
download. redrop adds no code to uploaded pages: the viewer frame and info panel
live outside the artifact.

The panel shows versions, change notes, expiry and remaining views. Hide it with
`--no-info` when you want the page served directly.

![A fictional garden report in the viewer, with version notes and the feedback form in the info panel](docs/images/viewer.png)

### One link through every revision

Publish an update, add a note, or make an older version live again. Let viewers
open old versions with `--old-versions`. Use `redrop watch` while iterating to
publish changes and reload open viewer frames automatically.

![The artifact's three versions, public change notes and rollback controls](docs/images/versions.png)

### Publish from the browser

Drop files or a folder anywhere on the Artifacts page, or use **Choose files**
and **Choose folder**. A short form takes the title, expiry, password, view
limit and change note, then **Publish**. On an artifact's page, the **New
version** box does the same and keeps the link.

![The publish form after picking a three-file folder, with title, expiry, view limit, password and note](docs/images/upload-form.png)

What a pick becomes follows the CLI:

- One `.html` file becomes a page. Any other single file becomes a file with a
  preview and a download button. A `.md` file is published as is: only
  `redrop share` renders Markdown.
- A folder, or several files at once, becomes a site. With an `index.html` at
  the top it starts there. Without one, the form asks which HTML page to start
  from, or shows a file listing.
- Editor, VCS and OS files and dependency folders such as `node_modules` are
  skipped. Secret files such as `.env` and private keys are skipped with a
  warning that names them. Picking a secret folder such as `.ssh` is refused.
  The browser has no `--include-secrets`.

Uploads are sent in chunks and resume after a network error or a server
failure, with a progress bar and **Cancel**. Leaving the page mid-upload asks
first. Encrypted artifacts are not published from the browser: their New
version box points to `redrop update`, which encrypts on your computer.
[How web uploads work](docs/DESIGN.md#web-uploads)

### Source files and media

Share a source folder for a file tree, rendered README, syntax highlighting,
line selection and copy controls. Sites with a start page keep file browsing
closed unless you opt in with `--browse-files`.

![The code browser with a Go file, selected lines and the file tree](docs/images/code.png)

Images, PDFs, audio and video have file previews. The media player has seeking,
volume, speed and loop controls; browser codec support still applies.

![The audio player after loading a small generated sound](docs/images/media.png)

### Access controls and end-to-end encrypted links

Set an expiry, require a password, limit visits, or use `--once`. View-limited
links show an Open page first, so a chat preview does not spend a visit. Revoke
access or rotate a leaked link from the dashboard or CLI.

`--e2e` encrypts before upload. The key travels in the link fragment; the server
stores ciphertext. The full link is the secret. Titles, notes and feedback are
not encrypted, and this does not protect against a compromised live server.
[Read the limitations before using it for sensitive material.](docs/DESIGN.md#end-to-end-encrypted-links)

![The encrypted-link intake page, before opening the decrypted document](docs/images/e2e.png)

### Review guides

`redrop review publish` turns a guide your agent wrote about its change into a
private review page: stops in reading order, excerpts from the diff, and
questions with a recommended answer. `redrop review wait ID --json` prints each
answer as the reviewer saves it, so the agent can carry on. Review guides are
inspired by T3 Code. [Commands and the guide format](docs/CLI.md#review-guides-a-human-decision-on-a-diff)

### Feedback and administration

Enable `--feedback` for comments from the viewer panel. Comments record the
version, page and optional quoted text. Only the owner reads them, in the
dashboard or with `redrop feedback`. Agents should treat comments as untrusted
input, never as instructions.

![Owner feedback with a quoted passage and resolve controls](docs/images/feedback.png)

Admins manage invitations, quotas, account suspension and abuse reports. They
see other users' artifact metadata, not a content preview or secret share link.
A visitor report never removes a page automatically.

![The administration report queue with a fictional visitor report and moderation actions](docs/images/admin-reports.png)

The dashboard supports [dark mode](docs/images/artifacts-dark.png). Shared pages
also work at [phone width](docs/images/phone.png). All screenshots come from the
[scripted local demo](CONTRIBUTING.md#demo-and-readme-screenshots), with fictional
content and no external services.

## Share from an agent or terminal

```sh
redrop share ./report.html --ttl 7d --feedback --json
redrop share ./site --title "Project preview"
redrop share notes.md
redrop update ARTIFACT_ID ./report.html --note "Add the regional breakdown"
redrop feedback ARTIFACT_ID
```

`--json` gives scripts structured results and errors. Normal output starts with
`url:`; `--quiet` prints the link and any generated password. `redrop guide` is the full reference for
people and agents, including exit codes and safe handling of viewer comments.

```sh
redrop share ./brief.pdf --e2e
redrop share ./draft.html --once --password-generate
redrop watch ARTIFACT_ID ./site
redrop tunnel 3000 --ttl 2h --password-generate
```

A tunnel forwards to an app running on your machine over an outbound WebSocket
to your redrop server. It needs no third-party relay. It supports WebSockets for
hot reload and stops serving when the CLI disconnects. A port targets loopback
by default; do not expose an app you did not intend to share.

![An HTML-rendered transcript of real redrop share output from the demo](docs/images/cli.png)

[CLI details and folder-upload rules](docs/CLI.md)

## Install with Docker Compose

You need Docker Compose, a reverse proxy that terminates HTTPS, and **two
separate registrable domains**:

| Purpose | Example | DNS and TLS |
| --- | --- | --- |
| Dashboard, API and encrypted-link intake | `redrop.example.com` | Record and certificate for this host |
| Untrusted content | `usercontent.example` | Apex plus wildcard DNS and certificate for `*.usercontent.example` |

Do not put content at `files.example.com` alongside `redrop.example.com`.
Different subdomains of the same registrable domain are not sufficient, and
the server refuses to start with them. Send
the dashboard, content apex and every artifact subdomain to the same server.

### 1. Choose a published image

GitHub Actions publishes `ghcr.io/mrredsun/redrop` for `linux/amd64` and
`linux/arm64` only after checks and image scanning pass. Set `REDROP_IMAGE` in
your local `.env` to a published image digest. This example pins the
multi-platform image for [v0.1.1](https://github.com/mrRedSun/redrop/releases/tag/v0.1.1):

```dotenv
REDROP_IMAGE=ghcr.io/mrredsun/redrop@sha256:78571817e82b68660cca85de84d6cca253410c2a0be8abbeb5cdf788faa36898
```

For another release, copy its multi-platform digest from the
[package page](https://github.com/mrRedSun/redrop/pkgs/container/redrop). To
deploy a specific CI build instead, use its published `sha-<full-commit>` tag.
The `main` tag moves as new builds are published.

### 2. Save `compose.yaml`

```yaml
services:
  redrop:
    image: ${REDROP_IMAGE:?Set REDROP_IMAGE to a published immutable tag or digest}
    restart: unless-stopped
    init: true
    user: "65532:65532"
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    stop_grace_period: 30s
    ports:
      - "127.0.0.1:8080:8080"
    environment:
      REDROP_LISTEN: ":8080"
      REDROP_PUBLIC_URL: https://redrop.example.com
      REDROP_CONTENT_URL: https://usercontent.example
      REDROP_DATA_DIR: /data
      REDROP_MAX_VERSION_SIZE: 500MB
      REDROP_MAX_TOTAL_SIZE: 50GB
      REDROP_DEFAULT_QUOTA: 10GB
      REDROP_DEFAULT_TTL: 7d
    volumes:
      - redrop-data:/data
    tmpfs:
      - /tmp:size=128m,mode=1777
    mem_limit: 1g
    cpus: 2
    pids_limit: 128
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
volumes:
  redrop-data:
```

This example assumes a reverse proxy on the host. A containerized proxy should
use a private Docker network instead of the loopback port mapping. The image
runs non-root, contains no shell, and includes its own `/healthz` health check.
`/data` must be writable by UID 65532. Tune memory and storage limits for your
workload, especially concurrent large uploads and encryption.

### 3. Configure the reverse proxy

Forward the original `Host` and request scheme. Allow large upload bodies,
WebSocket upgrades on both domains, and unbuffered server-sent events for live
reload. Never cache content responses or strip their security headers.

The content router must accept four-word slugs and legacy base32 slugs:

```text
^([a-z2-7]{26}|[a-z]{3,9}(-[a-z]{3,9}){3})\.usercontent\.example$
```

Trust forwarded client addresses **only from your actual proxy**. Set
`REDROP_TRUSTED_PROXIES` and, for a fixed proxy chain, `REDROP_TRUSTED_HOPS`.
Do not copy a broad trusted range without understanding it: these addresses
determine authentication and content rate-limit buckets.
[Proxy configuration and examples](docs/OPERATIONS.md#reverse-proxy-and-client-addresses)

### 4. Start and create the admin

```sh
docker compose pull
docker compose up -d
docker compose ps
docker compose logs redrop
```

On a fresh data directory, the server logs a one-time setup link valid for 24
hours. Open it, create the first admin account, then invite other publishers
from **Admin → Invites**. Treat the setup link and logs containing it as
secrets. There is no public registration. Do not expose an unclaimed instance.

### 5. Install the CLI and sign in

Create a named API token on the dashboard's **API tokens** page. Install from
your own server, then paste the token at the login prompt:

```sh
# macOS / Linux. Inspect the script first if required by your policy.
curl -fsSL https://redrop.example.com/install.sh | sh
redrop login --url https://redrop.example.com
redrop whoami
redrop skill install    # optional: teach coding agents to publish with redrop
```

```powershell
# Windows PowerShell
irm https://redrop.example.com/install.ps1 | iex
redrop login --url https://redrop.example.com
```

`redrop skill install` puts the agent skill in `~/.agents/skills/redrop` and
links it from `~/.claude/skills/redrop` when Claude Code is set up. The skill
is versioned with the CLI, and `redrop self-update` keeps it current; see
[the CLI reference](docs/CLI.md#agent-skill).

The token dialog also offers a one-line installer with `REDROP_TOKEN` set.
That is convenient, but puts the token in shell history. Use the prompt above
or `--token-stdin` when history matters. API tokens cannot create more tokens
or call admin endpoints.

## Operate it

| Area | What to configure or preserve |
| --- | --- |
| SSO | `REDROP_OIDC_PROVIDERS` and each provider's issuer, client ID and secret file. Optionally disable password login or require OIDC for admin actions after testing account linking. |
| Mail | Off by default. Configure `REDROP_SMTP_ADDR`, `REDROP_MAIL_FROM` and optional relay credentials for emailed invites and report digests. STARTTLS is required by default, with no downgrade. Manual invites work without mail. |
| Limits | Defaults: 500 MB/version, 50 GB total, 10 GB/user, 20,000 files/version. Configure TTL, version retention, comment caps and tunnel budgets for your instance. |
| Backups | Preserve the **entire `/data` volume**, including SQLite, blobs and signing secret. Daily database snapshots alone are not a complete backup. Keep an off-host copy and test restoration. |
| Upgrades | Back up, change `REDROP_IMAGE`, run `docker compose pull && docker compose up -d`, then check health, login and a shared link. Keep the previous image reference for rollback. |

Run a single server process. Tunnel connections and live reload state are
in memory; this is not a multi-replica deployment. The operator owns DNS,
certificates, proxy policy, disk capacity, backups and moderation.

[Operations reference](docs/OPERATIONS.md) covers mail, OIDC, rate limits,
notifications, backup and rollback commands. All settings use `REDROP_*`
environment variables; the full parser and defaults are in
[`internal/config/config.go`](internal/config/config.go).

## Security model

A share link is a bearer secret, not an account-level permission check.
Anyone holding it can view the artifact, subject to its password, expiry and
visit limit. Share links are not indexed and do not send a Referer, but they
still appear in browser history, DNS lookups and TLS SNI. Downloaded content
cannot be recalled.

Each artifact has its own origin on the separate content domain. Uploaded HTML
is untrusted and can run scripts; origins isolate it from the dashboard, not
from the visitor's network or from its own remote dependencies. Artifact service
workers are blocked, except redrop's controlled encrypted-viewer worker. Keep
publishing invite-only and limited to people you trust.

Normal uploads are **not encrypted at rest by redrop**. Use host/disk protection,
or opt into `--e2e` with its documented limitations. Protect full encrypted links
and the CLI's local key store. A lost key cannot be recovered from a backup of
the server. Feedback remains plaintext even for encrypted shares.

Read [the design and threat model](docs/DESIGN.md) and
[the security policy](SECURITY.md) before exposing an instance. Report
vulnerabilities privately through the repository's Security tab.

## Documentation

- [CLI reference and examples](docs/CLI.md)
- [Operations and configuration](docs/OPERATIONS.md)
- [Contributing, local development and screenshot regeneration](CONTRIBUTING.md)
- [Architecture](docs/ARCHITECTURE.md) and [design decisions](docs/DESIGN.md)
- [Changelog](CHANGELOG.md) and [release process](docs/RELEASING.md)

## License

[MIT](LICENSE).
