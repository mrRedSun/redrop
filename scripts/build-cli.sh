#!/bin/sh
# Cross-compile the redrop CLI for every supported platform into <outdir>, with
# a SHA256SUMS file next to the binaries. The one build the image (Dockerfile,
# "cli" stage), the release job (CI) and scripts/dev-server.sh all run, so the
# binaries a server hands out are built exactly as the release ones are.
#
#   scripts/build-cli.sh <outdir>
#
# Version stamps (docs/RELEASING.md "Version stamps") come from the
# environment: VERSION (default "dev"), COMMIT (shortened to 12 characters) and
# DATE (RFC 3339). POSIX sh, so it runs in the Alpine Go image as well.
set -eu

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  echo "usage: $0 <outdir>" >&2
  exit 2
fi
# Resolve the output directory before changing to the repository root, so a
# relative <outdir> means relative to where the script was run.
mkdir -p "$1"
out=$(cd "$1" && pwd)

version=${VERSION:-dev}
commit=$(printf '%.12s' "${COMMIT:-}")
date=${DATE:-}
ldflags="-s -w -X main.version=${version} -X main.commit=${commit} -X main.date=${date}"

# Build from the repository root, wherever the script is run from.
cd "$(dirname "$0")/.."

for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64; do
  os=${target%/*}
  arch=${target#*/}
  ext=""
  [ "$os" = windows ] && ext=.exe
  # No VCS build info: the image's CLI (built without .git) has none, and the
  # binaries must not differ by where they were built.
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -buildvcs=false \
    -ldflags "$ldflags" -o "$out/redrop-$os-$arch$ext" ./cmd/redrop
done
(cd "$out" && sha256sum redrop-* > SHA256SUMS)
