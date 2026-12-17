#!/usr/bin/env bash
# Build and (re)start the LAN-only development server as a transient systemd unit.
# Dashboard: http://$IP:8080   Artifacts: http://<slug>.$DASHED.sslip.io:8080
#
# It is a persistent development instance, not a disposable fixture: it stops
# and replaces the unit of the same name and writes outside the checkout.
# Environment (defaults in parentheses):
#   REDROP_DEV_ROOT  state directory ($HOME/redrop-dev): data/, cli/, bin/
#   REDROP_DEV_DATA  the server's data directory ($REDROP_DEV_ROOT/data)
#   REDROP_DEV_CLI   the CLI builds /install.sh serves ($REDROP_DEV_ROOT/cli)
#   REDROP_DEV_BIN   the server binary's directory ($REDROP_DEV_ROOT/bin)
#   REDROP_DEV_UNIT  the transient systemd unit (redrop-dev)
#   REDROP_DEV_IP    the address the dashboard is reached at (this host's first)
set -euo pipefail
cd "$(dirname "$0")/.."

IP=${REDROP_DEV_IP:-$(hostname -I | awk '{print $1}')}
DASHED=${IP//./-}
ROOT=${REDROP_DEV_ROOT:-$HOME/redrop-dev}
DATA=${REDROP_DEV_DATA:-$ROOT/data}
CLI=${REDROP_DEV_CLI:-$ROOT/cli}
BIN=${REDROP_DEV_BIN:-$ROOT/bin}
UNIT=${REDROP_DEV_UNIT:-redrop-dev}
mkdir -p "$DATA" "$CLI" "$BIN"

# Build before embedding, retaining dist/.gitkeep (Vite empties only its assets).
(cd web && npm run build)

# Stamp the same main-build version CI does (0.0.0-main+<sha> before the
# first tag, X.Y.Z-main.N+<sha> after one; see docs/RELEASING.md), so the
# served CLIs are recognised as main builds that track this server.
VERSION=$(scripts/release/version.sh)
SHA=$(git rev-parse HEAD | cut -c1-12)
DATE=$(git log -1 --format=%cI 2>/dev/null || date -u +%Y-%m-%dT%H:%M:%SZ)
LDFLAGS="-s -w -X github.com/mrRedSun/redrop/internal/httpapi.Version=$VERSION -X github.com/mrRedSun/redrop/internal/httpapi.Commit=$SHA -X github.com/mrRedSun/redrop/internal/httpapi.Date=$DATE"
go build -trimpath -ldflags "$LDFLAGS" -o "$BIN/redrop-server" ./cmd/redrop-server

# Cross-compile the CLI builds /install.sh serves, as CI and the image do.
VERSION=$VERSION COMMIT=$SHA DATE=$DATE scripts/build-cli.sh "$CLI"

systemctl stop "$UNIT" 2>/dev/null || true
systemctl reset-failed "$UNIT" 2>/dev/null || true
systemd-run --unit="$UNIT" --collect --quiet \
  -E REDROP_LISTEN=:8080 \
  -E REDROP_DATA_DIR="$DATA" \
  -E REDROP_CLI_DIR="$CLI" \
  -E REDROP_PUBLIC_URL="http://$IP:8080" \
  -E REDROP_CONTENT_URL="http://$DASHED.sslip.io:8080" \
  "$BIN/redrop-server" serve
sleep 1
# Do not echo the bootstrap URL or other journal lines containing one-time secrets.
systemctl --quiet is-active "$UNIT"
echo "$UNIT is active"
echo "Dashboard: http://$IP:8080"
