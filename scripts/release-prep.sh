#!/usr/bin/env bash
# Prepare CHANGELOG.md for release X.Y.Z, for a release-prep pull request.
#
#   scripts/release-prep.sh X.Y.Z [YYYY-MM-DD]     (date defaults to today, UTC)
#
# Checks that X.Y.Z is a plain semver release above the newest one in the
# changelog and that tag vX.Y.Z exists neither locally nor on origin. Then it
# turns the Unreleased section into "## [X.Y.Z] - date" under a fresh, empty
# "## [Unreleased]", and adds or updates the compare links at the bottom.
# It edits CHANGELOG.md only: no commit, no tag, no push. See docs/RELEASING.md.
set -euo pipefail

REPO_URL=https://github.com/mrRedSun/redrop

die() { echo "release-prep: $*" >&2; exit 1; }

if [ $# -lt 1 ] || [ $# -gt 2 ]; then die "usage: scripts/release-prep.sh X.Y.Z [YYYY-MM-DD]"; fi
version=$1
date=${2:-$(date -u +%Y-%m-%d)}

semver='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
[[ $version =~ $semver ]] || die "version must be X.Y.Z without a v or a suffix, got '$version'"
new=("${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}")

[[ $date =~ ^([0-9]{4})-([0-9]{2})-([0-9]{2})$ ]] || die "date must be YYYY-MM-DD, got '$date'"
month=$((10#${BASH_REMATCH[2]})) day=$((10#${BASH_REMATCH[3]}))
{ [ "$month" -ge 1 ] && [ "$month" -le 12 ] && [ "$day" -ge 1 ] && [ "$day" -le 31 ]; } ||
  die "date '$date' is not a calendar date"

cd "$(git rev-parse --show-toplevel)"
changelog=CHANGELOG.md
[ -f "$changelog" ] || die "no $changelog at the repository root"

tag=v$version
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  die "tag $tag already exists locally"
fi
if git remote get-url origin >/dev/null 2>&1; then
  rc=0
  git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null || rc=$?
  case $rc in
    0) die "tag $tag already exists on origin" ;;
    2) ;; # not found
    *) die "cannot list tags on origin (git ls-remote exit $rc)" ;;
  esac
fi

unreleased_re='^## [[]?[Uu]nreleased[]]?[[:space:]]*$'
count=$(grep -cE "$unreleased_re" "$changelog" || true)
[ "$count" = 1 ] || die "$changelog needs exactly one '## Unreleased' heading, found $count"
if grep -qE "^## \[$version\]" "$changelog"; then
  die "$changelog already has a section for $version"
fi

# The entries under Unreleased: from its heading to the next "## ".
entries=$(awk -v re="$unreleased_re" '
  $0 ~ re { on = 1; next }
  on && /^## / { exit }
  on && /^[[:space:]]*[-*] [^[:space:]]/ { n++ }
  END { print n + 0 }' "$changelog")
[ "$entries" -gt 0 ] || die "the Unreleased section has no entries"

# The newest released version is the first "## [A.B.C]" heading.
prev=$(grep -oE '^## \[[0-9]+\.[0-9]+\.[0-9]+\]' "$changelog" | head -n1 | tr -d '#[] ' || true)
if [ -n "$prev" ]; then
  IFS=. read -r -a old <<<"$prev"
  greater=0
  for i in 0 1 2; do
    if [ "${new[i]}" -gt "${old[i]}" ]; then greater=1; break; fi
    if [ "${new[i]}" -lt "${old[i]}" ]; then break; fi
  done
  [ "$greater" = 1 ] || die "$version is not above the newest release in $changelog ($prev)"
  version_link="$REPO_URL/compare/v$prev...$tag"
else
  version_link="$REPO_URL/releases/tag/$tag"
fi

tmp=$(mktemp "$changelog.XXXXXX")
trap 'rm -f "$tmp"' EXIT
awk -v re="$unreleased_re" -v ver="$version" -v date="$date" \
    -v unrel_link="[Unreleased]: $REPO_URL/compare/$tag...HEAD" \
    -v ver_link="[$version]: $version_link" '
  # Buffer everything; the trailing run of link definitions and blank lines
  # is rewritten with the new links first.
  { lines[NR] = $0 }
  END {
    last = NR
    while (last > 0 && (lines[last] ~ /^[[:space:]]*$/ || lines[last] ~ /^\[[^]]+\]: /)) last--
    for (i = 1; i <= last; i++) {
      if (lines[i] ~ re) {
        print "## [Unreleased]"
        print ""
        print "## [" ver "] - " date
      } else {
        print lines[i]
      }
    }
    print ""
    print unrel_link
    print ver_link
    for (i = last + 1; i <= NR; i++) {
      l = lines[i]
      if (l ~ /^[[:space:]]*$/) continue
      if (tolower(l) ~ /^\[unreleased\]: /) continue
      if (index(l, "[" ver "]: ") == 1) continue
      print l
    }
  }' "$changelog" >"$tmp"
# Copy over rather than rename, so the file keeps its mode.
cat "$tmp" >"$changelog"

echo "CHANGELOG.md: Unreleased is now [$version] - $date ($entries entries)."
echo "Review the diff, commit it on a release/$tag branch and open the release-prep PR."
