#!/usr/bin/env bash
set -euo pipefail

# Publishes all 10 never-expiring showcase artifacts with the redrop CLI and
# emits a validated JSON file ready for REDROP_MARKETING_EXAMPLES_FILE.
#
# Prerequisites:
#   - `redrop` in PATH (or override via REDROP_BIN=/path/to/redrop)
#   - Logged in (`redrop login`) against a server with REDROP_ALLOW_NEVER=true
#   - `jq` and `curl` installed
#
# Usage:
#   ./examples/showcase/publish.sh [output-file]
#   (defaults to ./examples.json in the current directory)

REDROP="${REDROP_BIN:-redrop}"
OUT="${1:-examples.json}"
PASS="${SHOWCASE_PASSPHRASE:-redrop-demo}"
KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

for bin in "$REDROP" jq curl; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "error: required command not found: $bin" >&2
    exit 1
  fi
done

share_url() {
  local json
  json="$("$REDROP" --json "$@")"
  printf '%s' "$json" | jq -er '.url'
}

echo "Publishing showcase artifacts from ${KIT_DIR}..." >&2

html_url="$(share_url share "${KIT_DIR}/html-report/index.html" \
  --ttl never --no-feedback --title "Checkout latency report")"

md_url="$(share_url share "${KIT_DIR}/markdown-doc/architecture-notes.md" \
  --ttl never --no-feedback --title "Storage architecture notes")"

site_url="$(share_url share "${KIT_DIR}/bundle-site" \
  --spa --ttl never --no-feedback --title "Latency budget calculator")"

code_base_url="$(share_url share "${KIT_DIR}/bundle-code" \
  --browse-files --ttl never --no-feedback --title "Cache middleware sample")"
code_url="${code_base_url%/}/__redrop/browse/"

image_url="$(share_url share "${KIT_DIR}/file-image/topology.svg" \
  --ttl never --no-feedback --title "Origin isolation topology")"

media_url="$(share_url share "${KIT_DIR}/file-media/chime.wav" \
  --ttl never --no-feedback --title "Build completion chime")"

file_code_url="$(share_url share "${KIT_DIR}/file-code/release-manifest.json" \
  --ttl never --no-feedback --title "Release manifest JSON")"

review_url="$(share_url review publish \
  --guide "${KIT_DIR}/review-guide/guide.json" \
  --diff "${KIT_DIR}/review-guide/change.diff" \
  --ttl never --title "Retry jitter review")"

# Finish round 1 so public visitors see a clean read-only review tour.
review_origin="${review_url%/}"
curl -fsS -X POST "${review_origin}/__redrop/review/events" \
  -H "Origin: ${review_origin}" \
  -H "Content-Type: application/json" \
  -d '{"version":1,"expectedSeq":0,"event":{"v":1,"type":"review.finished","id":"fW6hR9bL2mY4dP8xC1nV5q","verdict":"approve","summary":"Public showcase tour (read-only)."}}' \
  >/dev/null

e2e_url="$(share_url share "${KIT_DIR}/e2e-encrypted/incident-postmortem.html" \
  --e2e --ttl never --no-feedback --title "Encrypted postmortem")"

gate_url="$(printf '%s' "$PASS" | "$REDROP" --json share "${KIT_DIR}/password-gate/launch-brief.html" \
  --password-file - --ttl never --no-feedback --title "Launch readiness brief" | jq -er '.url')"

jq -n \
  --arg html "$html_url" \
  --arg md "$md_url" \
  --arg site "$site_url" \
  --arg code "$code_url" \
  --arg image "$image_url" \
  --arg media "$media_url" \
  --arg file_code "$file_code_url" \
  --arg review "$review_url" \
  --arg e2e "$e2e_url" \
  --arg gate "$gate_url" \
  --arg pass "$PASS" \
  '{
    "html-report": { "url": $html },
    "markdown-doc": { "url": $md },
    "bundle-site": { "url": $site },
    "bundle-code": { "url": $code },
    "file-image": { "url": $image },
    "file-media": { "url": $media },
    "file-code": { "url": $file_code },
    "review-guide": { "url": $review },
    "e2e-encrypted": { "url": $e2e },
    "password-gate": { "url": $gate, "passphrase": $pass }
  }' > "$OUT"

echo "Wrote ${OUT}. Set REDROP_MARKETING_EXAMPLES_FILE=${OUT} alongside REDROP_MARKETING_PAGE=true." >&2
