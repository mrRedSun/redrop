# Changelog

All notable changes to redrop are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/). Each pull request adds its line
under Unreleased; `scripts/release-prep.sh` dates that section when a
release is cut (see [docs/RELEASING.md](docs/RELEASING.md)). The GitHub
release notes, generated from pull-request titles, are the uncurated list.

## [Unreleased]

### Added

- Opt-in marketing site (`REDROP_MARKETING_PAGE=true`) now serves a dedicated `/examples` gallery page showcasing never-expiring example artifacts across every redrop type, with landing-page CTAs, progressive category filtering, zero lazy React transfer on `/examples`, `Allow: /examples$` in the marketing `robots.txt`, startup-validated live URL wiring via `REDROP_MARKETING_EXAMPLES_FILE`, and a ready-to-publish sample kit under `examples/showcase/`. (#110)
- `GET /readyz` reports readiness: `200` when the database answers and the data directory takes writes within 2 seconds, otherwise `503` naming the failed check (`database` or `data_dir`) without error details. Probes within a second of a finished check share its result. `/healthz` stays the liveness check (docs/OPERATIONS.md "Health and readiness"). (#95)

### Changed

- Redesigned the opt-in marketing landing page (`REDROP_MARKETING_PAGE=true`) with a balanced above-the-fold hero, an interactive five-mode CLI switcher, browser-framed product showcases, live in-page link rotation/revocation, version rollback, and comment resolution demos, tightened editorial copy, and a refreshed 1200x630 Open Graph preview image while keeping the strict `marketingPolicy` CSP, Option A design tokens, and bundle budgets intact. (#109)
- Artifact kinds, classes and statuses, review states, report sources, statuses and categories, and email statuses are named types in `internal/domain`, so the compiler rejects one used as another. The HTTP API, stored values and the `pkg/api` types are unchanged. (#108)
- Fixed the docs' stale `web/` paths after the workspace reorganization, and a test (`internal/docpaths`) now fails when `docs/*.md` or `README.md` quotes a repository path that does not exist. The boundary tests also keep `internal/httpapi` from importing `internal/store` directly. (#95)
- The CLI gives command-line mistakes (unknown commands and flags, missing or extra arguments, missing required flags) exit code 2 through typed errors instead of matching cobra's error text. `redrop review <unknown>` now exits 2 instead of printing the `review` help, and every command-line mistake ends with a `--help` hint. (#95)
- The store recognizes SQLite constraint violations (artifact id and slug collisions, repeated review event ids) by their extended result code instead of matching the error text. (#95)
- Import boundary tests now also fail when `internal/store` imports a service, a transport, `pkg/api`, `net/http` or Fuego, when `internal/sharing` imports a transport, Fuego or `net/http` itself, and when any package other than `internal/httpapi` imports Fuego. (#95)
- The dashboard's wire Schemas are generated from `web/openapi.json` (`npm run gen:openapi-schemas`, checked by `check:generated`) instead of handwritten next to a compile-time type lock. Feature schemas only narrow the few fields the OpenAPI document cannot describe. Dashboard unit tests sit next to the code they cover. Atom families take structural keys instead of strings joined with `@` or `|` and split again. (#94)
- Aligned the zero-JS share page CSS recipes (`@redrop/ui/recipes.css` and `apps/share/src/styles/{card,panel,browse,media,frame}.css`) with `@redrop/ui`, unifying button/input height (`36px`), `var(--rd-radius-md)` / `var(--rd-radius-lg)` geometry, `.rd-tag` pill badges, cool-slate surface hierarchy, `--rd-s1..--rd-s9` spacing rhythm, and focus/hover states across share cards, gates, listings, info panels, code browser, and media viewer while keeping zero web fonts and zero React/Tailwind on share pages.
- Aligned the dashboard and marketing landing page onto `@redrop/ui` and the Option A aesthetic (`BrandMark`, header `ThemeToggleButton` backed by `next-themes`, semantic surface tokens across dashboard cards/tables/embeds, and unified indigo primary CTAs, header brand/theme controls, and `@redrop/design` tokens across Marketing).
- Rebuilt the review guide UI on `@redrop/ui` (`BrandMark`, `ThemeToggleButton`, and unified primitives), deleted `review-doc.css`, and consolidated the Option A design directly into `review-ui.css` and `review-page.css` using `@redrop/design` tokens across both standalone review pages and Marketing's `ReviewEmbed`.
- Unified the design palette and editorial web fonts across the dashboard, share pages, review guides, marketing landing page, and transactional emails around the Option A cool-slate + indigo theme (`#3343d1` / `#a3aeff`) and shared `Doc Sans` / `Doc Mono` woff2 fonts (`@redrop/ui/fonts.css`). Share artifact pages stay on system fonts with zero web-font transfer.
- Reorganized the frontend under `web/` into an npm workspaces monorepo (`packages/{design,security-core,render-workers,ui,artifact-views,review}` and `apps/{share,dashboard,marketing,emails}`) with explicit workspace exports, per-workspace `typecheck`/`test` scripts and `README.md` contracts, and build-enforced package boundaries, with no visual or behavioral changes.

### Fixed

- The system end-to-end releases mock no longer logs its Docker healthcheck, which polled `/healthz` every 2 seconds and could land between the self-update test's two reads of the request log and fail it. (#96)
- A `/readyz` check records its end before it answers the probes waiting on it. A probe could return first, so the finished result was reused for slightly longer than a second, which also made a readiness test flaky. (#98)

## [0.3.0] - 2026-12-18

### Added

- `REDROP_MARKETING_PAGE=true` serves a product landing page on the content apex, which search engines may index, with its own strict content security policy and an apex `robots.txt` that allows only that page, its assets, its link preview image and its favicons. The page shows redrop's own UI live on fictional data: the info panel, a review guide tour, the artifact list, versions and comments. It fetches nothing and keeps whatever a visitor types in the page. Off by default: self-hosted servers keep the neutral, unindexed apex page, and artifact hosts are never indexed.

### Changed

- Skill: new default doc-page template: embedded IBM Plex, single-column layout with margin contents, diagram and illustration patterns, consistent spacing scale. The template is now about 150 KB (was 22 KB) and still makes no external requests.
- Review guides use the doc-page template's design: its fonts (served by the share build, no external requests), its colors in both themes, its spacing scale and hairline rows, and one reading column with the stop list in the left track. Page titles step down the heading scale by length, so a long merge request title takes three or four lines instead of a screenful, and identifiers in titles are set in mono and no longer break mid-word. The fonts in the review page and the doc-page template are renamed Doc Sans and Doc Mono, in their CSS and in the font files, because they are modified subsets of IBM Plex and the SIL Open Font License reserves the name "Plex".
- The CLI checks `--ttl`, `--password`, `--password-file`, `--password-generate`, `--once` and `--max-views` the same way in `share`, `set`, `review publish` and `tunnel`. Now refused everywhere: an empty password file (`review publish` accepted one), an empty `--password` (`set --password ""` used to remove the password; use `--no-password`), and `--once` together with `--max-views` even as `--max-views 1` (`share` allowed that). `redrop login` takes its server URL from the same flag, environment and saved-login order as every other command.
- CLI exit codes are one table in the source, checked against the exit codes in `redrop guide`; the guide is now `cmd/redrop/guide.md`.
- `docs/CLI.md` is generated from `cmd/redrop/guide.md`, so it is the same reference `redrop guide` prints, exit codes included; a test fails when they differ.
- The Go API client moved from `pkg/client` to `internal/client`, so other Go modules can no longer import it. `pkg/api`, the JSON wire types, stays public and imports no internal package.
- Schema migration 13 stores each artifact's class in `artifacts.kind` (`plain`, `e2e`, `review` or `tunnel`), backfilled from existing versions. New tunnels no longer get a placeholder version row; tunnels created earlier keep theirs and work as before. Rolling back to a release before this one needs the backup taken before the upgrade (see docs/OPERATIONS.md).

### Fixed

- The server refuses to open a SQLite database whose schema version is newer than the running binary (`ErrSchemaTooNew`) instead of running against it after a downgrade.
- Blob writes fsync both the file and its directory, and a deduplicated blob whose size does not match is replaced atomically.
- A live reload stream stays open when re-reading its artifact fails for a server-side reason; only a deleted artifact or a refused access ends it.
- The retention sweep deletes expired artifacts only together with the IDs it reports, so a read error can no longer remove artifacts without ending their live streams and tunnels.
- Content hosts answer a database lookup error with a neutral 500 that does not count against the miss-rate limits, and log 5xx responses as metadata only (`status`, `method`, `duration_ms`, `host_class`), without slugs or paths.
- The periodic expiry sweep ends active tunnels, live streams and review long polls of the artifacts it purges.

## [0.2.0] - 2026-12-14

### Added

- `redrop skill install`, `update`, `status`, `uninstall` and `show` install the agent skill for using redrop from the CLI itself, in `.agents/skills/redrop` with a Claude Code link, and keep it in step with the CLI; `self-update` refreshes it and `whoami` says when it is out of date (#75).
- Review guides: `redrop review` publishes a git diff with a short tour
  (`guide.json`) as an artifact of kind `review`, checked against the exact
  diff bytes; anyone who can open the link answers through the review
  endpoints, and `redrop review wait --json` prints each answer as it
  arrives, exiting 0 once the reviewer finishes (9 on `--timeout`). The
  owner API reads status, events, a folded summary and resolves comments.
  Reviews are plaintext. The link is an interactive review page: a short
  tour with questions, line comments, verdicts and a finish, under its own
  strict content security policy. (#76)

### Changed

- The README now points to published releases and pins the Docker Compose example to the v0.1.1 multi-platform image digest. (#74)

## [0.1.1] - 2026-12-12

### Security

- A slow profile or account request can no longer undo a suspension or
  demotion made while it was open: account writes change only their own
  fields, authenticated JSON requests check the session, token and account
  again once the body arrives, and a JSON body must arrive within 30
  seconds. (#68)
- A password change sent before a password reset can no longer set the
  password afterwards: it applies only if the password and the session are
  unchanged. (#68)
- Password resets and password changes revoke all of the account's API
  tokens and end the tunnels connected with them. The dashboard says so.
  (#68)
- Other websites can no longer lock a network out of password sign-in:
  single sign-on starts have their own limit, charged only for a working
  provider, and sign-on starts and invite or reset link lookups refuse
  cross-site requests that are not navigations. (#68)
- A site with file browsing off no longer lists its subdirectories, which
  showed the names of files no page links to. Directory matching is
  case-sensitive and a long listing says it is partial. (#68)
- `redrop update` and `redrop watch` refuse, with nothing sent, when the
  server says an artifact is not end-to-end encrypted but this machine has
  its key, instead of uploading plaintext. (#68)
- Behind a trusted proxy, every `X-Forwarded-For` header line counts, so a
  client cannot pick the address its rate limits use when the proxy adds a
  separate line. (#68)
- The server refuses to start when the dashboard and content URLs share a
  registrable domain. (#68)

## [0.1.0] - 2026-12-11

### Added

- Self-hosted sharing for agent output: `redrop share` publishes a file,
  folder or HTML page and returns a private link, and each artifact is served
  exactly as uploaded on its own subdomain. Includes accounts with invites,
  OIDC sign-in and TOTP, API tokens, resumable uploads, passwords, view
  limits, expiry, versions and a management dashboard. (#1)
- Container image for amd64 and arm64, run with Docker Compose. The server
  hands out checksummed CLI builds through `/install.sh` and `/install.ps1`.
  (#2)
- Publish from the dashboard: drop files or a folder on the artifact list for
  a new artifact, or on an artifact's page for a new version, with the same
  options as the CLI. (#55)
- Viewer page for HTML and sites: the artifact runs untouched in a frame on
  its own origin, next to an info panel with title, expiry, versions and
  notes. The address bar follows navigation inside the frame. `--no-info`
  turns the panel off. (#17, #21)
- End-to-end encrypted links (`redrop share --e2e`): the CLI encrypts before
  upload, the key stays in the link's `#k=` fragment, and the server stores
  only ciphertext. (#33)
- Tunnels: `redrop tunnel 3000` shares an app running on your machine through
  a private link, with the same password, expiry and revoke controls as
  artifacts. (#34)
- `redrop watch` publishes a new version whenever the source changes, and
  open viewer pages reload live while it runs (`--no-live` turns that off).
  (#20, #32)
- Viewer feedback, off by default: viewers comment from the info panel, and
  the owner reads comments in the dashboard or with `redrop feedback`. (#24)
- Media player for video and audio, image zoom, and a code browser with
  syntax highlighting and rendered Markdown. Browsing a site's files needs the
  owner's "Allow browsing files" setting (`redrop set --browse-files`). (#51)
- `redrop share notes.md` publishes Markdown as a styled page and keeps the
  original for download. (#18)
- Abuse handling: a report link on redrop's own pages, an admin queue with
  revoke and suspend, automatic flags for credential forms that post to
  another site and for executables, and an optional webhook. (#35)
- Email over SMTP, off by default: invite emails and batched abuse-report
  alerts in designed HTML, with send status, resend, bounce handling and
  `redrop-server mail-test`. (#41, #45)
- Releases: a version tag publishes CLI binaries for Linux, macOS and Windows
  with checksums and build-provenance attestations. `redrop version` shows
  the CLI and server versions and warns when the CLI is too old for the
  server. `redrop self-update` installs a release. (#31)
- Readable four-word links such as `amber-otter-quilt-river`. Older
  26-character links keep working. (#3)
- One-line CLI setup: creating an API token shows a command that installs
  the CLI and signs it in. (#6)
- Favicons on the dashboard, the content domain and redrop's own pages.
  Requests for them never count as views. (#5)
- A README with screenshots, CLI and operations guides, and
  `scripts/demo.sh`, which starts a throwaway demo instance with sample
  content. (#53, #58)
- MIT license. (#4)

### Changed

- New dashboard look based on shadcn/ui: a collapsible sidebar, breadcrumbs,
  Geist fonts, and new tables, badges and empty states. Pages and features
  are the same. (#61)
- `main` builds made after a release show how far past it they are:
  `0.1.1-main.4+<commit>` is four commits after v0.1.0, and it sorts below
  the next release. `redrop version` and `redrop self-update` never compare
  these builds with releases. Release images are tagged `vX.Y.Z`, never
  `latest`. (#62)
- The CLI checks an `ID|URL` argument before sending any request. A
  malformed one now exits 2 (usage) instead of 4 (not found). (#33)
- Updated dependencies: Go modules (#29, #37, #56) and dashboard packages,
  including Effect 4.2 and Vite 8.4 (#38, #50, #60).

### Fixed

- `redrop watch` rejects a source it cannot publish when it starts, not at
  the first change. `install.sh` downloads to a staging file and moves the
  binary into place only after the checksum passes, and refuses an HTTPS to
  HTTP redirect. (#23)
- Tunnels: a request with a body could get a truncated answer when the app
  answered quickly, and a request whose app answers before reading the whole
  body could stall. The server now keeps the visitor's body readable after
  the answer starts. (#64)

### Security

- Fixes from security review A: per-network limits for every client-keyed
  limiter (IPv6 grouped by /64), per-account sign-in backoff, single-use TOTP
  codes, admin SSO that linking another identity cannot bypass, owners
  unable to undo an administrator's revocation, and no invite or reset
  tokens in logs. (#26)
- Fixes from security review B: disk budgets for pending uploads, bounded
  archive processing, secret files such as `.env` left out of folder uploads,
  identical answers for unknown reserved paths, and private, atomic CLI
  config writes. (#27)
- Build with Go 1.26.12 and golang.org/x/net v0.64.0 for GO-2026-7052,
  GO-2026-7051, GO-2026-7049 and GO-2026-7037. (#54)
- go-jose v4.1.6 for a denial of service (CVE-2026-116587).
- Supply chain: SHA-pinned GitHub Actions, Dependabot, govulncheck in CI, a
  weekly rescan of the published image, and private vulnerability reporting
  in SECURITY.md. (#28)

[Unreleased]: https://github.com/mrRedSun/redrop/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/mrRedSun/redrop/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/mrRedSun/redrop/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/mrRedSun/redrop/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/mrRedSun/redrop/releases/tag/v0.1.0
