# Full-system end-to-end harness

Runs the **candidate container image** (`redrop:scan` by default), hardened as
in production (uid 65532, read-only root, all capabilities dropped,
`no-new-privileges`, `/tmp` tmpfs), against suites that drive it from a runner
container with the CLI shipped in that image and Playwright's browsers
(Chromium; Firefox and WebKit for the encrypted viewer). Nothing here needs
the Docker socket or a browser on the host, and nothing needs the network
except the upgrade profile's one pull of the previous release image.

```sh
system-e2e/run.sh [--profile loopback|proxy|upgrade|all] [--no-build] [-- PLAYWRIGHT ARGS]
```

Each profile is its own Compose project with its own volumes, torn down on
exit (pass or fail). `--no-build` uses `REDROP_IMAGE` as it is; CI builds the
image first. Needs Docker with Compose v2 and `openssl` (for the proxy
profile's throwaway CA).

## Profiles

| Profile | Topology | Runs |
|---|---|---|
| `loopback` | server and runner share one network namespace; app on `127.0.0.1:8080`, artifacts on `*.localhost:8080` | `scripts/e2e.sh`, then the dashboard API contract check (`runner/suite.sh`) |
| `proxy` | server behind TLS-terminating Caddy with real host names | the Playwright suite in `tests/` (`runner/proxy-suite.sh`) |
| `upgrade` | loopback, as `loopback`; the previous release, then the candidate, on one data volume | seed on the previous release, upgrade checks, the encrypted viewer in Firefox and WebKit, rollback refusal (`runner/upgrade-suite.sh`) |
| `all` | | `loopback`, `proxy`, then `upgrade` |

### Proxy profile

`compose.proxy.yaml` on one bridge network with fixed addresses for the three
services the others must find:

| Service | Role |
|---|---|
| `dns` (dnsmasq) | resolves `*.redrop.test` and `*.usercontent.test` to Caddy; nothing else resolves |
| `caddy` | TLS for `app.redrop.test`, `usercontent.test`, `*.usercontent.test`, `oidc.redrop.test`, `releases.redrop.test`; `flush_interval -1` for SSE and WebSocket; appends `X-Forwarded-For` |
| `redrop` | the candidate; `REDROP_TRUSTED_PROXIES` is the bridge, `REDROP_TRUSTED_HOPS=1` |
| `mailpit` | SMTP on `:1025`, API on `:8025` (invites and the abuse digest arrive here) |
| `mock-oidc` | OpenID Connect provider: discovery, JWKS, PKCE authorization-code flow (`mocks/oidc.mjs`) |
| `mock-releases` | GitHub releases API stand-in for `redrop self-update`, with a bad-checksum variant under `/bad` (`mocks/releases.mjs`) |
| `runner` | Playwright, the CLI, Node; trusts the CA through `SSL_CERT_FILE`, `NODE_EXTRA_CA_CERTS` and Chromium's NSS database; HTTPS errors are never ignored |

`certs/gen.sh` creates a CA and a SAN leaf certificate per run, deletes the CA
key once the leaf is signed, and writes them to a temporary directory that
`run.sh` removes. The server trusts the CA only through `SSL_CERT_FILE`, so
its OIDC client verifies the provider as in production.

### Phases and the restart

`run.sh` runs `playwright test --project=main` (the `setup` project creates
the admin through the one-time link first), stops and starts the server
container on the same data volume, then runs `--project=after-restart`
(`tests/after-restart.spec.ts`). The runner has no Docker access; the restart
is `run.sh`'s job. State the phases share lives in the runner's `/state`
volume (`helpers/state.ts`).

### Upgrade profile

`compose.upgrade.yaml`, loopback topology (the runner shares the server's
network namespace; app on `http://127.0.0.1:8080`, artifacts on
`http://<slug>.usercontent.localhost:8080`). `run.sh` drives three phases;
no container gets the Docker socket.

1. **Seed** on the previous release (`REDROP_UPGRADE_FROM_IMAGE`, default
   `ghcr.io/mrredsun/redrop:v0.2.0` pinned by digest), hardened like the
   candidate, on a fresh volume. The `setup` project creates the admin from
   the setup link, then `tests/upgrade-seed.spec.ts` uses that release's own
   CLI (`redrop-previous` in the runner) to create a user and an API token, a
   page with two versions, a password-gated page, an `--e2e` file, a review
   guide, a tunnel (online, then stopped and offline) and an admin-revoked
   page (404).
2. **Upgrade**: `run.sh` stops the old server and starts the candidate on the
   same volume. `tests/upgrade-verify.spec.ts` (Chromium) checks that all of
   it still works with the same session, token, passwords and `#k=` link,
   that the revocation holds, and that new pages, `--e2e` files and tunnels
   publish. Then `tests/encrypted-cross-browser.spec.ts` runs in the
   `firefox` and `webkit` projects: a new `--e2e` file and the one encrypted
   before the upgrade both decrypt in each engine. `*.localhost` is a secure
   context in all three engines, so no certificate exception is involved.
   Each link opens in a fresh page: Playwright 1.65's WebKit asserts when a
   page navigates cross-site into a page with Cross-Origin-Opener-Policy
   (microsoft/playwright#44254).
3. **Rollback refusal**: `run.sh` stops the candidate, and
   `runner/schema-tool.py` (no network) copies the upgraded `redrop.db` to a
   scratch volume, raises its `PRAGMA user_version` by one and checkpoints
   the write-ahead log away. The candidate started on that copy must exit
   non-zero with the schema-too-new error, and the file's SHA-256 must not
   change.

The seed phase writes a secret-free summary (artifact ids and links without
keys) to `upgrade-state.json` in the results directory, which
`SYSE2E_RESULTS_DIR` receives on failure. Passwords, the token and the link
key stay in the runner's `/state` volume, removed with the project.

### Suite layout

| File | Covers |
|---|---|
| `tests/setup.spec.ts` | the one-time setup link creates the admin |
| `tests/dashboard.spec.ts` | sign-in, tokens, emailed invite, artifact settings, abuse report to digest |
| `tests/cli-and-features.spec.ts` | CLI configuration and exit codes, passwords and limits, skill install, self-update, viewer feedback, review guides, media, code browser, end-to-end encryption |
| `tests/marketing.spec.ts` | landing page, islands, theme, robots |
| `tests/proxy-security.spec.ts` | cookie isolation, forwarded-for handling, WebSocket and SSE, live reload, OIDC, state for the restart, the sign-in limit |
| `tests/after-restart.spec.ts` | state and revocations after the restart, final log and data hygiene |
| `tests/upgrade-seed.spec.ts` | upgrade profile: state created on the previous release with its CLI |
| `tests/upgrade-verify.spec.ts` | upgrade profile: that state on the candidate, new publishes, log and data hygiene |
| `tests/encrypted-cross-browser.spec.ts` | upgrade profile: the encrypted viewer in Firefox and WebKit |

Rules the suite follows: one worker and no retries (the server rate-limits by
network, and the specs share the admin account); wait for events (a mail, a
response, a URL), never for time; every secret a spec uses is registered with
`helpers/secrets.ts`, and the hygiene specs fail if one reaches the server's
log or data directory.

## Local development

```sh
docker build -t redrop:scan .                    # the candidate image
system-e2e/run.sh --profile proxy --no-build -- --grep 'setup|cookies'
SYSE2E_RESULTS_DIR=/tmp/pw system-e2e/run.sh --profile proxy --no-build   # keep traces of a failure
system-e2e/run.sh --profile upgrade --no-build   # pulls REDROP_UPGRADE_FROM_IMAGE if it is missing
web/node_modules/.bin/tsc -p system-e2e/tsconfig.json                      # typecheck the suite
```

`--grep` must match `setup` too when the spec needs the admin. The sign-in
rate limit is per network and account: a spec that signs in as the admin
spends from a budget of five attempts per five minutes.

## Rollback and ownership

The harness only reads the image under test and creates disposable
resources; there is nothing to roll back. A failed run leaves nothing behind
(`docker ps -a` and `docker volume ls` show no `redrop-syse2e-*`). The
Playwright version in `runner/Dockerfile` must match `web/package-lock.json`;
change both together.
