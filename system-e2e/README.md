# Full-system end-to-end harness

Runs the **candidate container image** (`redrop:scan` by default), hardened as
in production (uid 65532, read-only root, all capabilities dropped,
`no-new-privileges`, `/tmp` tmpfs), against suites that drive it from a runner
container with the CLI shipped in that image and Playwright's Chromium.
Nothing here needs the Docker socket, a browser on the host, or the network.

```sh
system-e2e/run.sh [--profile loopback|proxy|all] [--no-build] [-- PLAYWRIGHT ARGS]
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

### Suite layout

| File | Covers |
|---|---|
| `tests/setup.spec.ts` | the one-time setup link creates the admin |
| `tests/dashboard.spec.ts` | sign-in, tokens, emailed invite, artifact settings, abuse report to digest |
| `tests/cli-and-features.spec.ts` | CLI configuration and exit codes, passwords and limits, skill install, self-update, viewer feedback, review guides, media, code browser, end-to-end encryption |
| `tests/marketing.spec.ts` | landing page, islands, theme, robots |
| `tests/proxy-security.spec.ts` | cookie isolation, forwarded-for handling, WebSocket and SSE, live reload, OIDC, state for the restart, the sign-in limit |
| `tests/after-restart.spec.ts` | state and revocations after the restart, final log and data hygiene |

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
