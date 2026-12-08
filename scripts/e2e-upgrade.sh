#!/usr/bin/env bash
# Upgrade and rollback compatibility of end-to-end encrypted viewing between
# an earlier release (OLD_REF, e.g. the last tag) and this working tree, in a
# real Chromium profile (web/scripts/e2e-upgrade-browser.mjs). Everything is
# disposable: a temporary directory for the old source, both builds, the data
# dir and the browser profile, removed on exit. The servers listen on
# 127.0.0.1:PORT only.
#
#   scripts/e2e-upgrade.sh OLD_REF            (CHROMIUM selects a Chromium; PORT defaults to 18472)
#
# The working tree's web/ must be built (npm run build) and have node_modules.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OLD_REF=${1:?usage: scripts/e2e-upgrade.sh OLD_REF}
PORT=${PORT:-18472}
WORK=$(mktemp -d /tmp/redrop-e2e-upgrade.XXXXXX)
trap 'rm -rf "${WORK:?}"' EXIT
mkdir -p "$WORK/old" "$WORK/bin"
git -C "$ROOT" archive "$OLD_REF" | tar -x -C "$WORK/old"
ln -s "$ROOT/web/node_modules" "$WORK/old/web/node_modules"
(cd "$WORK/old/web" && npm run build >"$WORK/old-build.log" 2>&1) || { cat "$WORK/old-build.log"; exit 1; }
for release in old new; do
  src=$ROOT; [ "$release" = old ] && src=$WORK/old
  (cd "$src" && go build -trimpath -o "$WORK/bin/$release-server" ./cmd/redrop-server && CGO_ENABLED=0 go build -trimpath -o "$WORK/bin/$release-cli" ./cmd/redrop)
done
cat > "$WORK/config.json" <<JSON
{"old":{"server":"$WORK/bin/old-server","cli":"$WORK/bin/old-cli"},"new":{"server":"$WORK/bin/new-server","cli":"$WORK/bin/new-cli"},"work":"$WORK/run","port":$PORT}
JSON
cd "$ROOT/web" && node scripts/e2e-upgrade-browser.mjs "$WORK/config.json"
