#!/usr/bin/env bash
# Runs inside the system-e2e runner container for the "proxy" profile
# (system-e2e/run.sh starts it): the Playwright suite in system-e2e/tests
# against https://app.redrop.test through Caddy, with real DNS and a
# throwaway CA that Chromium, Node and the CLI all trust.
#
#   redrop-system-e2e-proxy main [PLAYWRIGHT ARGS...]      everything up to the restart
#   redrop-system-e2e-proxy restarted [PLAYWRIGHT ARGS...] after run.sh restarted the server
#
# Needs SETUP_TOKEN (the server's one-time setup token) for "main".
set -euo pipefail
phase=${1:?usage: redrop-system-e2e-proxy main|restarted [playwright args]}
shift
case $phase in main | restarted) ;; *)
  printf 'unknown phase: %s\n' "$phase" >&2
  exit 2
  ;; esac
die() { printf 'FAIL  %s\n' "$*" >&2; exit 1; }

mkdir -p "$HOME"
export E2E_PHASE=$phase

printf '== preflight\n'
for host in app.redrop.test usercontent.test probe.usercontent.test oidc.redrop.test releases.redrop.test; do
  getent hosts "$host" >/dev/null || die "$host does not resolve (is the dns service the runner's resolver?)"
done
curl -fsS --max-time 10 https://app.redrop.test/api/v1/version >/dev/null \
  || die "https://app.redrop.test is not reachable with the test CA (SSL_CERT_FILE=$SSL_CERT_FILE)"
[ -s /logs/server.log ] || die "the server log stream is empty"
[ -n "$(find /data -type f -print -quit)" ] || die "the data volume is empty"
unreadable=$(find /data ! -readable -print -quit)
[ -z "$unreadable" ] || die "the runner cannot read $unreadable"

# Chromium on Linux trusts what is in the user's NSS database; the system
# store is read-only here. This is the browser's real verification path, not
# a bypass: the suite never sets ignoreHTTPSErrors.
if [ ! -d "$HOME/.pki/nssdb" ]; then
  mkdir -p "$HOME/.pki/nssdb"
  certutil -d "sql:$HOME/.pki/nssdb" -N --empty-password
  certutil -d "sql:$HOME/.pki/nssdb" -A -t 'C,,' -n 'redrop system e2e root CA' -i /certs/ca.crt
fi
printf '  ok  CLI %s, Node %s, %s\n' "$(redrop version --json 2>/dev/null | jq -r .cli 2>/dev/null || echo '?')" "$(node -v)" "$(/src/web/node_modules/.bin/playwright --version)"

cd /src/system-e2e
project=main
[ "$phase" = restarted ] && project=after-restart
printf '\n== playwright (%s)\n' "$project"
# Results land in a host directory (/results) that run.sh, running as another
# uid, copies out and removes afterwards; leave them removable by it.
umask 0000
exec /src/web/node_modules/.bin/playwright test --project="$project" "$@"
