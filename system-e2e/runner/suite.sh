#!/usr/bin/env bash
# Runs inside the system-e2e runner container (system-e2e/run.sh starts it):
# scripts/e2e.sh, then the dashboard's API contract check, against the
# candidate server on 127.0.0.1:8080. Needs SETUP_TOKEN, the server's
# one-time setup token.
set -euo pipefail
: "${SETUP_TOKEN:?SETUP_TOKEN is required}"
step() { printf '\n== %s\n' "$*"; }
die() { printf 'FAIL  %s\n' "$*" >&2; exit 1; }

mkdir -p "$HOME"
export BASE=http://127.0.0.1:8080
export REDROP_CLI=/usr/local/bin/redrop
export REDROP_CONFIG="$HOME/redrop-cli.json"
export E2E_USER=admin
E2E_PASSWORD=$(openssl rand -hex 16)
export E2E_PASSWORD
export E2E_DATA_DIR=/data
export SERVER_LOG_CMD='cat /logs/server.log'
CHROMIUM=$(find /ms-playwright -path "*/chromium-*/chrome-linux*/chrome" -type f -print -quit 2>/dev/null)
[ -x "$CHROMIUM" ] || die "no Playwright Chromium under /ms-playwright"
export CHROMIUM

step "preflight"
getent hosts probe.localhost >/dev/null || die "*.localhost does not resolve (nss-myhostname)"
# e2e.sh greps the data dir for plaintext and keys; an unreadable file would
# make that check pass without looking.
[ -n "$(find /data -type f -print -quit)" ] || die "the data volume is empty"
unreadable=$(find /data ! -readable -print -quit)
[ -z "$unreadable" ] || die "the runner cannot read $unreadable"
[ -s /logs/server.log ] || die "the server log stream is empty"
printf '  ok  CLI %s, Chromium %s, Node %s\n' "$REDROP_CLI" "$CHROMIUM" "$(node -v)"

step "scripts/e2e.sh"
start=$SECONDS
timeout 20m /src/scripts/e2e.sh
printf '  (%ss)\n' "$((SECONDS - start))"

step "npm run check:contract"
start=$SECONDS
(cd /src/web && timeout 5m npm run --silent check:contract)
printf '  (%ss)\n' "$((SECONDS - start))"

printf '\nSYSTEM E2E PASSED\n'
