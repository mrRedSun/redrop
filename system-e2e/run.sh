#!/usr/bin/env bash
# Full-system end-to-end run against the candidate container image: starts
# the hardened server (system-e2e/compose.yaml), streams its log to a host
# file, and runs scripts/e2e.sh and the API contract check in the runner
# container with the CLI shipped in the image. Each run is its own Compose
# project with its own volume and is removed on exit, pass or fail.
#
#   system-e2e/run.sh [--profile loopback] [--no-build]
#
#   --profile NAME  loopback (default): app on 127.0.0.1:8080, artifacts on
#                   *.localhost:8080, inside one network namespace.
#   --no-build      use REDROP_IMAGE as it is (CI builds it first).
#
# REDROP_IMAGE selects the candidate image (default redrop:scan).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
usage() { sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; }

PROFILE=loopback
BUILD=1
while [ $# -gt 0 ]; do
  case $1 in
    --profile) [ $# -ge 2 ] || { usage >&2; exit 2; }; PROFILE=$2; shift 2 ;;
    --profile=*) PROFILE=${1#*=}; shift ;;
    --no-build) BUILD=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'unknown argument: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done
case $PROFILE in
  loopback) ;;
  *) printf 'unknown profile: %s (available: loopback)\n' "$PROFILE" >&2; exit 2 ;;
esac

export REDROP_IMAGE=${REDROP_IMAGE:-redrop:scan}
PROJECT=redrop-syse2e-$$
export REDROP_RUNNER_IMAGE=redrop-syse2e-runner:$PROJECT
WORK=$(mktemp -d "${TMPDIR:-/tmp}/redrop-syse2e.XXXXXX")
export REDROP_LOG_FILE="$WORK/server.log"
: > "$REDROP_LOG_FILE"
# The runner reads it as the server's uid.
chmod 644 "$REDROP_LOG_FILE"
LOG_PID=
compose() { docker compose --progress plain -p "$PROJECT" -f "$ROOT/system-e2e/compose.yaml" --profile runner "$@"; }
# Setup links are one-time secrets; keep them out of CI output.
redact() { sed -E 's#/setup/[A-Za-z0-9_-]+#/setup/<redacted>#g'; }

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  [ -z "$LOG_PID" ] || kill "$LOG_PID" 2>/dev/null || true
  if [ "$rc" != 0 ] && [ -s "$REDROP_LOG_FILE" ]; then
    printf '\n== last 200 server log lines\n' >&2
    tail -n 200 "$REDROP_LOG_FILE" | redact >&2
  fi
  compose down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 || true
  docker image rm "$REDROP_RUNNER_IMAGE" >/dev/null 2>&1 || true
  rm -rf "${WORK:?}"
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

start=$SECONDS
if [ "$BUILD" = 1 ]; then
  printf '== build %s\n' "$REDROP_IMAGE"
  docker build -t "$REDROP_IMAGE" "$ROOT"
fi
docker image inspect "$REDROP_IMAGE" >/dev/null 2>&1 || { printf 'image %s not found (drop --no-build to build it)\n' "$REDROP_IMAGE" >&2; exit 1; }

printf '== build runner (CLI from %s)\n' "$REDROP_IMAGE"
# The docker-driver builder sees images in the local store, such as a
# freshly loaded redrop:scan; a docker-container builder would pull instead.
compose build --builder default runner

printf '== start %s (profile %s)\n' "$REDROP_IMAGE" "$PROFILE"
compose up --detach --wait --wait-timeout 120 redrop
compose logs --follow --no-color --no-log-prefix redrop >> "$REDROP_LOG_FILE" 2>&1 &
LOG_PID=$!

token=
for _ in $(seq 1 150); do
  token=$(grep -oE '/setup/[A-Za-z0-9_-]+' "$REDROP_LOG_FILE" | head -n 1 | cut -d/ -f3 || true)
  [ -z "$token" ] || break
  sleep 0.2
done
[ -n "$token" ] || { printf 'no setup link in the server log after 30s\n' >&2; exit 1; }

printf '== run suite\n'
SETUP_TOKEN=$token compose run --rm --no-TTY -e SETUP_TOKEN runner
printf '== system e2e (%s) passed in %ss\n' "$PROFILE" "$((SECONDS - start))"
