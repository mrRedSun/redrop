#!/usr/bin/env bash
# Build and (re)start the LAN-only development server as a transient systemd unit.
# Dashboard: http://$IP:8080   Artifacts: http://<slug>.$DASHED.sslip.io:8080
set -euo pipefail
cd "$(dirname "$0")/.."

IP=${REDROP_DEV_IP:-$(hostname -I | awk '{print $1}')}
DASHED=${IP//./-}
DATA=${REDROP_DEV_DATA:-/root/redrop-dev/data}
CLI=${REDROP_DEV_CLI:-/root/redrop-dev/cli}
mkdir -p "$DATA" "$CLI" /root/redrop-dev/bin

# Build before embedding, retaining dist/.gitkeep (Vite empties only its assets).
(cd web && npm run build)

# Stamp the same main-build version CI does (0.0.0-main+<sha> before the
# first tag, X.Y.Z-main.N+<sha> after one; see docs/RELEASING.md), so the
# served CLIs are recognised as main builds that track this server.
VERSION=$(scripts/release/version.sh)
SHA=$(git rev-parse HEAD | cut -c1-12)
DATE=$(git log -1 --format=%cI 2>/dev/null || date -u +%Y-%m-%dT%H:%M:%SZ)
LDFLAGS="-s -w -X github.com/mrRedSun/redrop/internal/httpapi.Version=$VERSION -X github.com/mrRedSun/redrop/internal/httpapi.Commit=$SHA -X github.com/mrRedSun/redrop/internal/httpapi.Date=$DATE"
go build -trimpath -ldflags "$LDFLAGS" -o /root/redrop-dev/bin/redrop-server ./cmd/redrop-server

# Cross-compile CLI builds served by /install.sh
CLILDFLAGS="-s -w -X main.version=$VERSION -X main.commit=$SHA -X main.date=$DATE"
for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64; do
  os=${target%/*}; arch=${target#*/}; ext=""; [ "$os" = windows ] && ext=.exe
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "$CLILDFLAGS" -o "$CLI/redrop-$os-$arch$ext" ./cmd/redrop
done
(cd "$CLI" && sha256sum redrop-* > SHA256SUMS)

systemctl stop redrop-dev 2>/dev/null || true
systemctl reset-failed redrop-dev 2>/dev/null || true
systemd-run --unit=redrop-dev --collect --quiet \
  -E REDROP_LISTEN=:8080 \
  -E REDROP_DATA_DIR="$DATA" \
  -E REDROP_CLI_DIR="$CLI" \
  -E REDROP_PUBLIC_URL="http://$IP:8080" \
  -E REDROP_CONTENT_URL="http://$DASHED.sslip.io:8080" \
  /root/redrop-dev/bin/redrop-server serve
sleep 1
# Do not echo the bootstrap URL or other journal lines containing one-time secrets.
systemctl --quiet is-active redrop-dev
echo "redrop-dev is active"
echo "Dashboard: http://$IP:8080"
