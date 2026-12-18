#!/usr/bin/env bash
# Runs inside the system-e2e runner container for the "upgrade" profile
# (system-e2e/run.sh starts it), on loopback: 127.0.0.1:8080 for the app,
# *.usercontent.localhost:8080 for artifacts.
#
#   redrop-system-e2e-upgrade seed [PLAYWRIGHT ARGS...]    on the previous release
#   redrop-system-e2e-upgrade verify [PLAYWRIGHT ARGS...]  after run.sh started the candidate
#
# Needs SETUP_TOKEN (the previous release's one-time setup token) for "seed".
# "verify" runs the upgrade checks in Chromium, then the encrypted-viewer
# check in Firefox and WebKit.
set -euo pipefail
phase=${1:?usage: redrop-system-e2e-upgrade seed|verify [playwright args]}
shift
die() { printf 'FAIL  %s\n' "$*" >&2; exit 1; }
projects=()
case $phase in
  seed) projects=(--project=upgrade-seed) ;;
  verify) projects=(--project=upgrade-verify --project=firefox --project=webkit) ;;
  *) die "unknown phase: $phase" ;;
esac

mkdir -p "$HOME"
printf '== preflight (%s)\n' "$phase"
getent hosts probe.usercontent.localhost >/dev/null || die "*.localhost does not resolve (nss-myhostname)"
curl -fsS --max-time 10 http://127.0.0.1:8080/api/v1/version >/dev/null || die "the server on 127.0.0.1:8080 is not reachable"
[ -s /logs/server.log ] || die "the server log stream is empty"
[ -n "$(find /data -type f -print -quit)" ] || die "the data volume is empty"
unreadable=$(find /data ! -readable -print -quit)
[ -z "$unreadable" ] || die "the runner cannot read $unreadable"
# The CLI's default config points at no server here; give it the local one.
cli_version() { REDROP_CONFIG=$HOME/none.json "$1" version --json --url http://127.0.0.1:8080 2>/dev/null | jq -r .cli 2>/dev/null || echo '?'; }
printf '  ok  server %s, CLI %s (previous release %s), Node %s, %s\n' \
  "$(curl -fsS --max-time 10 http://127.0.0.1:8080/api/v1/version | jq -c .)" \
  "$(cli_version "$REDROP_CLI")" "$(cli_version "$REDROP_PREVIOUS_CLI")" \
  "$(node -v)" "$(/src/web/node_modules/.bin/playwright --version)"

cd /src/system-e2e
printf '\n== playwright (%s)\n' "${projects[*]}"
# Results land in a host directory (/results) that run.sh, running as another
# uid, copies out and removes afterwards; leave them removable by it.
umask 0000
exec /src/web/node_modules/.bin/playwright test "${projects[@]}" "$@"
