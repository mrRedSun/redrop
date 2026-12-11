#!/usr/bin/env bash
# Print the version stamp for a main (non-tag) build of the checkout's HEAD.
#
#   no stable vX.Y.Z tag reachable    0.0.0-main+<12-char sha>
#   N commits past vX.Y.Z             X.Y.(Z+1)-main.N+<12-char sha>
#
# The second form is a semver pre-release, so it sorts above vX.Y.Z and below
# the next patch release. Pre-release tags (v1.2.0-rc1) are not a base. Tag
# builds do not use this script: CI stamps them with the tag itself.
# See docs/RELEASING.md. Usage: scripts/release/version.sh [git-dir-or-worktree]
set -euo pipefail

repo=${1:-.}
git_() { git -C "$repo" "$@"; }

sha=$(git_ rev-parse --verify 'HEAD^{commit}')
short=${sha:0:12}

# A shallow clone has no tag history, and would silently report 0.0.0.
if [ "$(git_ rev-parse --is-shallow-repository)" = true ]; then
  echo "version.sh: $repo is a shallow clone; fetch the full history and tags (actions/checkout: fetch-depth: 0)" >&2
  exit 1
fi

if ! desc=$(git_ describe --tags --long --abbrev=12 --match 'v[0-9]*' --exclude 'v*-*' HEAD 2>/dev/null); then
  echo "0.0.0-main+$short"
  exit 0
fi

re='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-([0-9]+)-g[0-9a-f]+$'
if ! [[ $desc =~ $re ]]; then
  echo "version.sh: the nearest release tag is not vX.Y.Z (git describe: $desc)" >&2
  exit 1
fi
major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]} patch=${BASH_REMATCH[3]} n=${BASH_REMATCH[4]}
echo "$major.$minor.$((patch + 1))-main.$n+$short"
