#!/usr/bin/env bash
# Upgrade and rollback compatibility of end-to-end encrypted viewing between
# an earlier release (OLD_REF, e.g. the last tag) and this working tree, in a
# real Chromium profile (web/scripts/e2e-upgrade-browser.mjs). Everything is
# disposable: a temporary directory for the old source, both builds, the data
# dir and the browser profile, removed on exit. The servers listen on
# 127.0.0.1:PORT only.
#
#   scripts/e2e-upgrade.sh OLD_REF            (CHROMIUM selects a Chromium; PORT defaults to 18472;
#                                             TMPDIR on the working tree's file system saves a copy)
#
# The working tree's web/ must be built (npm run build) and have node_modules.
# The browser run tells the releases' workers apart by the legacy worker's
# global (self.RedropE2E), so OLD_REF must predate PR 7's security-core
# worker: origin/main until this branch ships.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OLD_REF=${1:?usage: scripts/e2e-upgrade.sh OLD_REF}
PORT=${PORT:-18472}
WORK=$(mktemp -d "${TMPDIR:-/tmp}/redrop-e2e-upgrade.XXXXXX")
trap 'rm -rf "${WORK:?}"' EXIT
mkdir -p "$WORK/old" "$WORK/bin"
git -C "$ROOT" archive "$OLD_REF" | tar -x -C "$WORK/old"
# A copy, not a symlink: the share build rejects any module it resolves
# outside its own tree. Hard links make it cheap when TMPDIR is on the same
# file system as the working tree. A failed hard-link copy leaves a partial
# tree, which the plain copy would nest inside, so it is removed first.
NM="$WORK/old/web/node_modules"
cp -al "$ROOT/web/node_modules" "$NM" 2>/dev/null || { rm -rf "$NM"; cp -a "$ROOT/web/node_modules" "$NM"; }
(cd "$WORK/old/web" && npm run build >"$WORK/old-build.log" 2>&1) || { cat "$WORK/old-build.log"; exit 1; }
for release in old new; do
  src=$ROOT; [ "$release" = old ] && src=$WORK/old
  (cd "$src" && go build -trimpath -o "$WORK/bin/$release-server" ./cmd/redrop-server && CGO_ENABLED=0 go build -trimpath -o "$WORK/bin/$release-cli" ./cmd/redrop)
done
cat > "$WORK/config.json" <<JSON
{"old":{"server":"$WORK/bin/old-server","cli":"$WORK/bin/old-cli"},"new":{"server":"$WORK/bin/new-server","cli":"$WORK/bin/new-cli"},"work":"$WORK/run","port":$PORT}
JSON
cd "$ROOT/web" && node scripts/e2e-upgrade-browser.mjs "$WORK/config.json"
