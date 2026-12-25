#!/usr/bin/env bash
# Full-system end-to-end run against the candidate container image: starts
# the hardened server and runs the suites in a test-runner container with the
# CLI shipped in the image. Each profile is its own Compose project with its
# own volumes and is removed on exit, pass or fail.
#
#   system-e2e/run.sh [--profile loopback|proxy|upgrade|all] [--no-build] [-- PLAYWRIGHT ARGS]
#
#   --profile NAME  loopback (default): app on 127.0.0.1:8080, artifacts on
#                   *.localhost:8080, inside one network namespace; runs
#                   scripts/e2e.sh and the API contract check
#                   (system-e2e/compose.yaml).
#                   proxy: the server behind TLS-terminating Caddy with real
#                   host names, DNS, a throwaway CA, Mailpit and mock identity
#                   provider and releases services; runs the Playwright suite
#                   in system-e2e/tests, restarting the server midway
#                   (system-e2e/compose.proxy.yaml).
#                   upgrade: the previous release seeded through Playwright,
#                   then the candidate on the same data volume (checks in
#                   Chromium, the encrypted viewer in Firefox and WebKit),
#                   then the candidate against a copy of that database with
#                   a newer schema version, which it must refuse unchanged
#                   (system-e2e/compose.upgrade.yaml).
#                   all: loopback, proxy, then upgrade.
#   --no-build      use REDROP_IMAGE as it is (CI builds it first).
#   -- ARGS         passed to `playwright test` (proxy only), e.g. --grep cookies.
#
# REDROP_IMAGE selects the candidate image (default redrop:scan).
# REDROP_UPGRADE_FROM_IMAGE selects the release the upgrade profile starts
# from (default the v0.2.0 release, pinned by digest).
# SYSE2E_RESULTS_DIR, when set, receives Playwright's failure artifacts
# (traces, screenshots, error context) and the upgrade manifest from a
# failed proxy or upgrade run.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
usage() { sed -n '2,34p' "$0" | sed 's/^# \{0,1\}//'; }

PROFILE=loopback
BUILD=1
PW_ARGS=()
while [ $# -gt 0 ]; do
  case $1 in
    --profile) [ $# -ge 2 ] || { usage >&2; exit 2; }; PROFILE=$2; shift 2 ;;
    --profile=*) PROFILE=${1#*=}; shift ;;
    --no-build) BUILD=0; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; PW_ARGS=("$@"); break ;;
    *) printf 'unknown argument: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done
case $PROFILE in
  loopback | proxy | upgrade | all) ;;
  *) printf 'unknown profile: %s (available: loopback, proxy, upgrade, all)\n' "$PROFILE" >&2; exit 2 ;;
esac
if [ ${#PW_ARGS[@]} -gt 0 ] && [ "$PROFILE" != proxy ]; then
  printf 'arguments after -- apply to the proxy profile only\n' >&2
  exit 2
fi

export REDROP_IMAGE=${REDROP_IMAGE:-redrop:scan}
# v0.2.0, the last release before the candidate (schema version 12).
export REDROP_UPGRADE_FROM_IMAGE=${REDROP_UPGRADE_FROM_IMAGE:-ghcr.io/mrredsun/redrop:v0.2.0@sha256:5eb295cc442f8c58276e5107734c25ae08b04466929ba1a6c7602d795711543e}
PROJECT=
COMPOSE_FILE=
WORK=
LOG_PID=
export REDROP_LOG_FILE=
# Setup links are one-time secrets; keep them out of CI output.
redact() { sed -E 's#/setup/[A-Za-z0-9_-]+#/setup/<redacted>#g'; }
compose() { docker compose --progress plain -p "$PROJECT" -f "$COMPOSE_FILE" --profile runner "$@"; }

# Starts a fresh Compose project and its work directory for one profile.
begin_profile() {
  PROJECT=redrop-syse2e-$1-$$
  COMPOSE_FILE=$ROOT/system-e2e/$2
  export REDROP_RUNNER_IMAGE=redrop-syse2e-runner:$PROJECT
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/redrop-syse2e.XXXXXX")
  REDROP_LOG_FILE=$WORK/server.log
  export REDROP_LOG_FILE
  : >"$REDROP_LOG_FILE"
  # The runner reads it as the server's uid.
  chmod 644 "$REDROP_LOG_FILE"
}

stop_log_stream() {
  [ -z "$LOG_PID" ] || kill "$LOG_PID" 2>/dev/null || true
  LOG_PID=
}

# Removes the active profile's containers, volumes, networks, images and files.
end_profile() {
  [ -n "$PROJECT" ] || return 0
  stop_log_stream
  compose down --volumes --remove-orphans --timeout 10 --rmi local >/dev/null 2>&1 || true
  docker image rm "$REDROP_RUNNER_IMAGE" >/dev/null 2>&1 || true
  rm -rf "${WORK:?}"
  PROJECT=
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [ "$rc" != 0 ] && [ -n "$PROJECT" ] && [ -s "$REDROP_LOG_FILE" ]; then
    printf '\n== last 200 server log lines\n' >&2
    tail -n 200 "$REDROP_LOG_FILE" | redact >&2
  fi
  end_profile
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Follows the server's log into REDROP_LOG_FILE from the given time on.
follow_log() {
  local since=()
  [ -z "${1:-}" ] || since=(--since "$1")
  compose logs --follow --no-color --no-log-prefix "${since[@]}" redrop >>"$REDROP_LOG_FILE" 2>&1 &
  LOG_PID=$!
}

# The one-time setup token the server prints on its first start.
wait_for_setup_token() {
  local token=
  for _ in $(seq 1 150); do
    token=$(grep -oE '/setup/[A-Za-z0-9_-]+' "$REDROP_LOG_FILE" | head -n 1 | cut -d/ -f3 || true)
    [ -z "$token" ] || break
    sleep 0.2
  done
  [ -n "$token" ] || { printf 'no setup link in the server log after 30s\n' >&2; return 1; }
  printf '%s' "$token"
}

build_candidate() {
  if [ "$BUILD" = 1 ]; then
    printf '== build %s\n' "$REDROP_IMAGE"
    docker build -t "$REDROP_IMAGE" "$ROOT"
    BUILD=0
  fi
  docker image inspect "$REDROP_IMAGE" >/dev/null 2>&1 || { printf 'image %s not found (drop --no-build to build it)\n' "$REDROP_IMAGE" >&2; exit 1; }
}

run_loopback() {
  begin_profile loopback compose.yaml
  local start=$SECONDS token
  printf '== build runner (CLI from %s)\n' "$REDROP_IMAGE"
  # The docker-driver builder sees images in the local store, such as a
  # freshly loaded redrop:scan; a docker-container builder would pull instead.
  compose build --builder default runner

  printf '== start %s (profile loopback)\n' "$REDROP_IMAGE"
  compose up --detach --wait --wait-timeout 120 redrop
  follow_log
  token=$(wait_for_setup_token)

  printf '== run suite\n'
  SETUP_TOKEN=$token compose run --rm --no-TTY -e SETUP_TOKEN runner
  printf '== system e2e (loopback) passed in %ss\n' "$((SECONDS - start))"
  end_profile
}

run_proxy() {
  begin_profile proxy compose.proxy.yaml
  local start=$SECONDS token since results
  export SYSE2E_CERTS=$WORK/certs
  "$ROOT/system-e2e/certs/gen.sh" "$SYSE2E_CERTS" >/dev/null
  results=$WORK/results
  mkdir -p "$results"
  # Written by the runner (uid 65532); copied out below on failure.
  chmod 777 "$results"
  export SYSE2E_RESULTS=$results

  printf '== build runner and dns (CLI from %s)\n' "$REDROP_IMAGE"
  compose build --builder default runner dns

  printf '== start %s behind Caddy (profile proxy)\n' "$REDROP_IMAGE"
  compose up --detach --wait --wait-timeout 180 redrop mock-releases
  follow_log
  token=$(wait_for_setup_token)

  printf '== run suite\n'
  if ! SETUP_TOKEN=$token compose run --rm --no-TTY -e SETUP_TOKEN runner main ${PW_ARGS[@]+"${PW_ARGS[@]}"}; then
    save_results "$results"
    return 1
  fi

  # The restart check: state written above must survive a server restart.
  # Stopping first lets the log stream end on its own, so the shutdown is
  # logged; the new stream starts after it.
  printf '\n== restart the server\n'
  compose stop --timeout 20 redrop
  wait "$LOG_PID" 2>/dev/null || true
  LOG_PID=
  since=$(date -u +%Y-%m-%dT%H:%M:%S.%NZ)
  compose start redrop
  compose up --detach --wait --wait-timeout 120 redrop
  follow_log "$since"

  if ! compose run --rm --no-TTY runner restarted ${PW_ARGS[@]+"${PW_ARGS[@]}"}; then
    save_results "$results"
    return 1
  fi
  printf '== system e2e (proxy) passed in %ss\n' "$((SECONDS - start))"
  end_profile
}

run_upgrade() {
  begin_profile upgrade compose.upgrade.yaml
  local start=$SECONDS token since results rollback rc before after
  results=$WORK/results
  mkdir -p "$results"
  # Written by the runner (uid 65532); copied out below on failure.
  chmod 777 "$results"
  export SYSE2E_RESULTS=$results

  printf '== pull %s\n' "$REDROP_UPGRADE_FROM_IMAGE"
  docker image inspect "$REDROP_UPGRADE_FROM_IMAGE" >/dev/null 2>&1 || docker pull --quiet "$REDROP_UPGRADE_FROM_IMAGE" >/dev/null
  export REDROP_SERVER_IMAGE=$REDROP_UPGRADE_FROM_IMAGE
  printf '== build runner (CLIs from %s and %s)\n' "$REDROP_UPGRADE_FROM_IMAGE" "$REDROP_IMAGE"
  compose build --builder default runner

  printf '== start %s (profile upgrade, seed)\n' "$REDROP_SERVER_IMAGE"
  compose up --detach --wait --wait-timeout 120 redrop
  follow_log
  token=$(wait_for_setup_token)
  if ! SETUP_TOKEN=$token compose run --rm --no-TTY -e SETUP_TOKEN runner seed; then
    save_results "$results"
    return 1
  fi

  # The upgrade: stop the old release (its log stream ends with it), then
  # start the candidate on the same volume.
  printf '\n== upgrade to %s on the same data volume\n' "$REDROP_IMAGE"
  compose stop --timeout 20 redrop
  wait "$LOG_PID" 2>/dev/null || true
  LOG_PID=
  since=$(date -u +%Y-%m-%dT%H:%M:%S.%NZ)
  export REDROP_SERVER_IMAGE=$REDROP_IMAGE
  compose up --detach --wait --wait-timeout 120 redrop
  follow_log "$since"
  if ! compose run --rm --no-TTY runner verify; then
    save_results "$results"
    return 1
  fi

  # The rollback: the candidate against a copy of the upgraded database whose
  # schema version is one ahead must refuse to start and not touch the file.
  printf '\n== rollback refusal (schema version one ahead)\n'
  compose stop --timeout 20 redrop
  wait "$LOG_PID" 2>/dev/null || true
  LOG_PID=
  before=$(compose run --rm --no-TTY schema-tool bump)
  printf '  copy: %s\n' "$before"
  rc=0
  rollback=$(timeout 120 docker compose --progress plain -p "$PROJECT" -f "$COMPOSE_FILE" --profile runner \
    run --rm --no-TTY rollback 2>&1) || rc=$?
  printf '%s\n' "$rollback" | redact | sed 's/^/  | /'
  after=$(compose run --rm --no-TTY schema-tool sum)
  [ "$rc" != 0 ] || { printf 'FAIL  the candidate started on a database with a newer schema\n' >&2; return 1; }
  [ "$rc" != 124 ] || { printf 'FAIL  the candidate neither started nor exited within 120s\n' >&2; return 1; }
  grep -q 'newer than this redrop supports' <<<"$rollback" \
    || { printf 'FAIL  exit %s without the schema-too-new error\n' "$rc" >&2; return 1; }
  [ "$(jq -r .sha256 <<<"$before")" = "$(jq -r .sha256 <<<"$after")" ] \
    || { printf 'FAIL  the refused start changed the database: %s -> %s\n' "$before" "$after" >&2; return 1; }
  printf '  ok  exit %s, schema-too-new error logged, SHA-256 %s unchanged\n' "$rc" "$(jq -r .sha256 <<<"$after")"
  printf '== system e2e (upgrade) passed in %ss\n' "$((SECONDS - start))"
  end_profile
}

save_results() {
  [ -n "${SYSE2E_RESULTS_DIR:-}" ] || return 0
  mkdir -p "$SYSE2E_RESULTS_DIR"
  cp -a "$1/." "$SYSE2E_RESULTS_DIR/" 2>/dev/null || true
  printf 'failure artifacts copied to %s\n' "$SYSE2E_RESULTS_DIR" >&2
}

build_candidate
case $PROFILE in
  loopback) run_loopback ;;
  proxy) run_proxy ;;
  upgrade) run_upgrade ;;
  all)
    run_loopback
    run_proxy
    run_upgrade
    ;;
esac
