#!/usr/bin/env bash
# Disposable loopback-only demo. Ctrl-C removes its processes and temporary data.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  ''|screenshots|check) ;;
  *) printf 'Usage: scripts/demo.sh [screenshots|check]\n' >&2; exit 2 ;;
esac
# Never inherit production credentials, mail, OIDC, proxy or storage settings.
exec env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" \
  CHROMIUM="${CHROMIUM:-$(command -v chromium-sandboxed || true)}" \
  CI="${CI:-}" node scripts/demo/run.mjs "${1:-serve}"
