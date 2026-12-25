# Contributing to redrop

Read [the design principles](docs/DESIGN.md#principles) before changing behavior.
An artifact is exactly what its owner uploaded. redrop never injects scripts,
rewrites HTML, or requires a page to cooperate with its viewer.

Use the [README](README.md#install-with-docker-compose) for installation and
[the operations reference](docs/OPERATIONS.md) for running a deployed instance.
This document covers working on the source.

## Toolchain and first build

Use Go **1.27** and Node **24**, with npm. `go.mod` and `web/package-lock.json`
pin the dependency graph. `@playwright/test` pins the browser tooling.
The Go server uses pure-Go SQLite; it does not require CGO.

```sh
cd web
npm ci
npm run build
cd ..
go build -o bin/redrop-server ./cmd/redrop-server
go build -o bin/redrop ./cmd/redrop
```

Build the frontend before building or testing the server. The server embeds
both `internal/webui/dist` and `internal/content/ui/dist`. These build outputs
are ignored, except their `.gitkeep` files. `check-assets` validates the
embedded share manifest without opening storage:

```sh
./bin/redrop-server check-assets
```

For the six CLI targets, build with `CGO_ENABLED=0`, `GOOS` set to `linux`,
`darwin` or `windows`, and `GOARCH` set to `amd64` or `arm64`.
The Dockerfile and release workflow show the version-stamping flags.

## Repository layout

| Path | Owns |
| --- | --- |
| `cmd/redrop-server` | Server entrypoint, invite/reset/mail commands, OpenAPI and asset validation |
| `cmd/redrop`, `internal/client`, `pkg/api` | CLI, its API client, and the public JSON wire types (`pkg/api` is the only importable package) |
| `internal/agentskill` | The agent skill embedded in the CLI (`skill/`) and its installer |
| `internal/cliconfig` | CLI config file, flag/environment/login precedence and the end-to-end key store |
| `internal/accounts`, `internal/sharing` | Account and artifact business rules |
| `internal/httpapi`, `internal/content` | API and artifact HTTP transports |
| `internal/store`, `internal/blob` | SQLite persistence and content-addressed blobs |
| `internal/tunnel` | WebSocket/yamux tunnel sessions and proxying |
| `internal/e2e`, `internal/security` | Encryption format, hashing, grants and rate limits |
| `web/apps/dashboard` | React dashboard (`@redrop/dashboard`), Effect services, atoms, forms and routes |
| `web/apps/share` | Zero-React share viewer, code browser, and E2E page entries (`@redrop/share`) |
| `web/apps/marketing`, `web/apps/emails` | Content-apex landing page (`@redrop/marketing`) and React Email templates (`@redrop/emails`) |
| `web/packages/*` | Shared frontend workspaces: `design`, `security-core`, `render-workers`, `ui`, `artifact-views`, and `review` |
| `web/demo`, `scripts/demo`, `docs/images` | Screenshot tests, disposable demo and committed captures |

[ARCHITECTURE.md](docs/ARCHITECTURE.md) maps the modules and request paths in
more detail. [DESIGN.md](docs/DESIGN.md) is the behavior and security contract;
`docs/design/` contains focused design write-ups.

## Local development server

`scripts/dev-server.sh` builds the frontend, server and all CLI targets, then
starts or replaces the `redrop-dev` transient systemd service. It is a
**persistent LAN development instance**, not a disposable test fixture. Read
its header and defaults before using it. It writes outside the checkout and
stops an existing service of the same name.

Configure `REDROP_DEV_ROOT` (default `$HOME/redrop-dev`), `REDROP_DEV_DATA`,
`REDROP_DEV_CLI`, `REDROP_DEV_BIN`, `REDROP_DEV_UNIT` and `REDROP_DEV_IP` to
select its state paths, unit name and address. `scripts/e2e.sh` reads the same
`REDROP_DEV_ROOT`. Content routing uses sslip.io. Do not point test
scripts at someone else's server or production data. Prefer the isolated demo
below for screenshots and a fresh instance for end-to-end tests.

For dashboard-only editing, `cd web && npm run dev` starts Vite; its proxy
configuration is in `web/apps/dashboard/vite.config.ts`. The served embedded dashboard only
changes after `npm run build` and a server rebuild/restart.

**CLI safety:** always set `REDROP_CONFIG` to a task-local file when testing.
The normal CLI config may point at a real server. Even `redrop version`
contacts the configured server. `REDROP_URL` and `REDROP_TOKEN` override the
saved login; clear them too when the test should use its own credentials.

## Demo and README screenshots

Install frontend dependencies once, then run:

```sh
./scripts/demo.sh                 # leave the seeded demo up until Ctrl-C
./scripts/demo.sh screenshots     # regenerate docs/images/*.png, then stop
./scripts/demo.sh check           # same browser assertions, no PNG writes
node --test --test-concurrency=1 scripts/demo/*.test.mjs # helpers, startup, isolation, cleanup
```

The script builds from this checkout. It clears inherited server/CLI settings,
binds loopback port `47853`, creates a private temporary data directory, and
seeds through the **real API and CLI**, never SQLite writes or test-only
endpoints. Re-running starts fresh rather than appending duplicate records.
It does not use `redrop-dev`, Docker volumes or any shared application state.

It creates an admin and two fictional users. The terminal prints the dashboard
URL, demo logins, the password gate's password and example viewer/code/tunnel
URLs. The sample collection includes a chart report, three distinct report
versions with notes, a multi-file site, Markdown, a PNG illustration, generated
audio and PDF, a source folder, password/view-limited/expired links, an
encrypted share, comments, visits, tokens and a visitor abuse report. The live
tunnel forwards to a separate loopback-only HTTP app started by this script.
No relay or public DNS service is needed. SMTP and OIDC are not enabled.

The demo keeps genuine HTTP loopback URLs rather than the README's HTTPS
example domains. Mapping those domains would also need local certificates,
HTTPS termination and matching CLI/Node routing. A fixed port keeps captures
stable without certificate exceptions or changes to the instance's security
settings. Port `47853` must be free; an occupied port fails instead of silently
choosing a different URL. Only the internal tunnel target uses an ephemeral
port, which is not shown in screenshots.

The runner delegates process ownership and cleanup to `lifecycle.mjs`, build
and startup to `server.mjs`, API requests to `api.mjs`, and the publication
scenario to `seed.mjs`. `visits.mjs` routes fictional clients through loopback;
`tunnel.mjs` owns the live preview target. `screenshots.mjs` runs Playwright and
checks the PNG budget. `media.mjs` generates the audio and PDF fixtures.

Ctrl-C and SIGTERM stop only the child processes owned by this run and remove
its temporary data, credentials, keys, logs and test results. Normal success
and failures clean up too. SIGKILL or host failure cannot run cleanup; identify
the abandoned `redrop-demo-*` directory and its processes before removing it.
Do not run multiple demo builds concurrently in one checkout because they
share the frontend build directories.

### Browser setup

The demo imports the same `web/scripts/browser-launch.ts` policy as the other
browser tests. It automatically uses a `chromium-sandboxed` wrapper on `PATH` when
there is one. To select such a wrapper explicitly:

```sh
CHROMIUM=/usr/local/bin/chromium-sandboxed ./scripts/demo.sh screenshots
```

Elsewhere, install the pinned Playwright Chromium:

```sh
cd web
npx --no-install playwright install --with-deps chromium
cd ..
./scripts/demo.sh check
```

A supplied `CHROMIUM` executable runs with its sandbox enabled. With no supplied
executable, the existing harness policy uses Playwright's Chromium without its
sandbox, for disposable local fixtures only. Do not use an unsandboxed browser
to visit untrusted or production content.

### Capture contract

`web/demo/screenshots.spec.mjs` asserts visible controls and loaded content
before each capture. It covers real login submission, both dashboard themes,
settings, versions, access log, owner feedback, the dashboard's drop zone, the
publish form, upload progress and the new-version zone (and its disabled state
for an encrypted artifact), the viewer panel, highlighted code, playable audio,
password unlock, encrypted intake plus decrypted viewing, Markdown, image preview, admin overview/reports, a real CLI transcript and a
390-pixel phone viewport. Browser requests are restricted to the local fixture
hosts. The CLI transcript is escaped into a small terminal-style HTML page;
its output is not invented or substituted. Captures blur the active control
and move the pointer away so clicks leave no focus ring or hover state.
Short pages are clipped to their content instead of padded to the default
viewport height. An artifact page's tab content sits below the new-version
zone, so those captures use the full page height.

Captures use fixed viewport sizes, 2x device scale, reduced motion, an `en-GB`
locale, UTC, and a browser clock held at the end of seeding. Server timestamps,
random slugs/IDs and platform fonts remain genuine and
can differ between runs. New artifact creations are spaced a second apart so
second-precision timestamps cannot change their list order. These are
reproducible scenarios, **not byte-for-byte
visual baselines**. No response mocking, patched database clock or screenshot
text replacement changes what the app shows. Most screenshots avoid links;
the detail and CLI captures deliberately show real throwaway loopback links.

If `oxipng` is installed, capture mode optimizes the PNGs losslessly. Otherwise
it keeps Chromium's compressed PNGs. The captures total only a few MiB; avoid
large videos, remote fonts, or photographic assets just for README decoration.

`poster.png` is rendered from `scripts/demo/content/poster.svg`. After changing
the SVG, regenerate the 1200 × 760 PNG with the same Chromium launch policy:

```sh
node web/demo/render-poster.mjs
```

This uses the installed Playwright browser or the `CHROMIUM` override described
above. No downloaded illustration or image conversion dependency is needed.

The upload captures pick `scripts/demo/content/site` through the folder input,
which feeds the same selection and publish code as a drop (a real folder drop
needs a native drag, which the test browser does not offer). They stop before
**Publish**, except the progress test, which publishes once its screenshot is
taken. That test holds the first chunk request with a route that delays it and
then continues it unchanged, so the real server answers and the bar sits at 0%
until the test releases it. Nothing is mocked. The capture therefore shows the
upload stage, not a part-way bar: the server's chunks are far larger than the
fixture.

CI runs `scripts/demo.sh check` after installing browsers, without writing or
uploading screenshots. To update the committed images, run capture mode
locally, inspect **every** PNG for broken/empty UI and privacy leaks, and commit
only the intended captures.

## Tests and checks

### Fast checks

```sh
go test ./...
go vet ./...
cd web
npm run typecheck
npm run lint
npm test
npm run check:generated
npm run build
```

Check Go formatting with `gofmt -l .`. CSS uses the configured Prettier recipe:
`npm run format:css` and `npm run check:css`. The lint task also checks invisible
Unicode characters. Keep generated output and its source in the same change.

### Race and browser suites

```sh
go test -race -shuffle=on -count=3 -p 2 ./...
cd web
npx --no-install playwright install --with-deps chromium firefox webkit
CHROMIUM=/usr/local/bin/chromium-sandboxed npm run test:browser
npm run test:browser:e2e
cd ..
./scripts/demo.sh check
```

The `CHROMIUM` override is host-specific; omit it on CI with pinned Playwright
browsers. The Go browser tests create disposable servers themselves. The
end-to-end encryption browser suite also exercises Firefox and WebKit, and
reports engine limitations such as a missing Navigation API. `-p 2` bounds
parallel package memory locally; CI runs its own race/shuffle configuration.

### End-to-end and contract checks

`scripts/e2e.sh` exercises the CLI, installers, uploads, gates, versions,
feedback and tunnels against a **running** server. Set `BASE`, `REDROP_CLI`,
`E2E_USER` and `E2E_PASSWORD` explicitly. A fresh server can use `SETUP_TOKEN`.
Use a fresh disposable data directory: this script creates and changes state.
It defaults to the LAN dev server when `BASE` is absent, so never omit it
accidentally. Read its header before running it. It also needs Bash, curl,
Python 3 and the platform tools used by its installer probes.

`cd web && npm run check:contract` checks the Effect schemas against a running
server; see `web/scripts/contract-check.ts` for the test credentials and server
requirements. `scripts/e2e-upgrade.sh OLD_REF` checks encrypted-viewer upgrade
and rollback in a persistent browser profile on disposable data. Its legacy
worker fixture requires a compatible old ref; read the script's header.

`system-e2e/run.sh` runs the candidate container image, hardened as in
production, through those scripts (`--profile loopback`) and through a
Playwright suite behind TLS-terminating Caddy with mail, a mock identity
provider and a server restart (`--profile proxy`). It needs only Docker;
CI runs both profiles on the scanned image. See `system-e2e/README.md`.

Fuzz seed corpora run with `go test`. For a bounded fuzzing session, run one
target at a time, for example:

```sh
go test ./internal/ids -run '^$' -fuzz FuzzValidSlug -fuzztime 30s -parallel 2
go test ./internal/content -run '^$' -fuzz FuzzPreviewPaths -fuzztime 30s -parallel 2
go test ./internal/sharing -run '^$' -fuzz FuzzArchiveFraming -fuzztime 30s -parallel 2
go test ./internal/sharing -run '^$' -fuzz FuzzTextPreview -fuzztime 30s -parallel 2
```

## Generated files and drift checks

| Source | Regenerate | Verify |
| --- | --- | --- |
| `web/packages/design/specs/tokens.json` | `npm run gen:tokens` | `npm run check:tokens` |
| `web/packages/design/specs/preview-policy.json` | `npm run gen:policy` | `npm run check:policy` |
| `web/packages/design/specs/share-contract.json` | `npm run gen:contract` | `npm run check:contract-gen` |
| `web/packages/design/specs/file-types.json` | `npm run gen:file-types` | `npm run check:file-types` |
| `web/apps/emails` and design tokens | `npm run gen:emails` | Regenerate and check `git diff --exit-code -- internal/mail/templates` from the root |
| Go API definitions | `npm run gen:api` | Review the OpenAPI diff and run the contract check |
| `cmd/redrop/guide.md` (`docs/CLI.md`) | `go generate ./cmd/redrop` (from the root) | `go test ./cmd/redrop -run TestCLIDocIsGenerated` |

Run npm commands from `web/`. Never edit `docs/CLI.md` by hand. `check:generated` groups the token, policy,
contract and file-type drift checks. `npm run build` validates the share asset
manifest, dependency graph and security boundaries. Generated CSS, Go/TS
contracts and mail templates are checked in; embedded bundles are not.

## Code standards and boundaries

Keep handlers thin. Account and sharing services own policy and return
transport-independent errors. `internal/httpapi` maps them to API responses;
`internal/content` maps them to viewer/gate pages. Keep admin metadata ports
separate from owner operations that return secret links or content.

Dashboard components submit form values to feature atoms. Feature endpoints
own request construction and schema decoding through the Effect API service.
Do not add a second fetch/cache layer inside a component. Shared viewer code
belongs in `web/apps/share`, `web/packages/render-workers`, `web/packages/security-core`, or `web/packages/design`, not in the dashboard bundle.

Keep tests beside the behavior they cover. Test denied access, malformed input,
shutdown, privacy and failure paths as well as successful rendering. A visual
change must not weaken CSP or add cooperation requirements to an artifact.
Update the design document when changing a contract, and explain any departure
from an existing decision.

## Pull requests and releases

Use a focused branch named `feat/...`, `fix/...`, `docs/...`, `chore/...` or
`release/...`. Never push to the default branch. Use Conventional Commit-style
PR titles, such as `docs: explain local screenshot regeneration`; CI rejects
other titles. Keep commits terse and reviewable, with the repository's
configured human Git identity. Do not add tool attribution or generated-by
trailers.

Add one line per user-visible change under `## Unreleased` in
[CHANGELOG.md](CHANGELOG.md), in the Added, Changed, Fixed or Security group,
ending with the PR number in parentheses. CI fails a pull request that
changes code or docs without one. A PR where nothing user-visible changes
(tests, refactoring, CI) takes the `skip-changelog` label instead. CI also
labels the PR from its title type, which groups the generated release notes;
see [RELEASING.md](docs/RELEASING.md#pull-requests-and-the-changelog).

Before pushing, inspect the full diff and run relevant local checks. In the PR,
state the behavior changed, exact test commands/results and anything not
verified. Monitor required CI checks and fix failures on the same branch.
Do not merge while checks fail. Maintainers normally squash-merge after checks
pass; deployment and post-deployment validation belong to the operator.

Production images are built and published **only by GitHub Actions**, to GHCR.
Do not manually build/publish release images from a development host. CI pins
actions by full commit SHA, scans the image and stamps immutable commit tags.
See [RELEASING.md](docs/RELEASING.md) for the tag and provenance workflow.

This repository is public. Use `redrop.example.com`, `usercontent.example`,
loopback, or RFC 5737 documentation addresses in examples. Use clearly
fictional users and content. Never commit real domains, LAN addresses, names,
email addresses, credentials, logs, production data or working share keys.
Inspect screenshots as carefully as source. Security vulnerabilities belong
in the private reporting flow in [SECURITY.md](SECURITY.md), not public issues.
