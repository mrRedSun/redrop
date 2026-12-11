# Cutting a release

How a `vX.Y.Z` redrop release is built and published. Everything runs in
GitHub Actions on a tag push; nothing is built or uploaded locally.

## What happens on a `v*` tag

One workflow, `ci.yml`, runs on the tag. Nothing is published unless its
`test` job (frontend checks, `gofmt`, `go vet`, the race suite, govulncheck)
passes first:

| Job | Needs | Permissions | Publishes |
|---|---|---|---|
| `test` | | `contents: read` | nothing |
| `image` | `test` | `packages: write` | Multi-arch image on `ghcr.io/mrredsun/redrop`, tags `vX.Y.Z` and `sha-<full commit>` (plus `main` on main pushes, and never `latest`), after a Trivy scan |
| `release-build` | `test` | `id-token: write`, `attestations: write` | Builds the six CLI binaries and `SHA256SUMS`, and attests their provenance; hands `dist/` to the next job as a workflow artifact |
| `release-publish` | `release-build` | `contents: write` | The GitHub Release with the binaries, `SHA256SUMS`, and notes generated from PR titles |

The release jobs run on tags only. Building and publishing are separate jobs
so the third-party release action never runs next to a token that can sign
attestations. The release build is hermetic: no Go build cache, no VCS build
info.

A tag containing `-` (`v1.0.0-rc1`) is published as a **prerelease**. GitHub's
"latest release", which `redrop self-update` installs by default, never
points at a prerelease. `self-update --version` accepts stable `vX.Y.Z` tags
only, so testers install a release candidate by downloading its binary from
the release page and checking it against that release's `SHA256SUMS` and
attestation (see [Trust model](#trust-model)).

### Version stamps

`-ldflags` stamps three values into the server and the CLI:

| Build | `version` | `commit` | `date` |
|---|---|---|---|
| `go build` locally | `dev` | (empty) | (empty) |
| `scripts/dev-server.sh` | main-build version | `<12-char sha>` | commit time |
| CI on `main` and pull requests (image) | main-build version | `<12-char sha>` | commit time, UTC |
| CI on a `v*` tag (image and release) | `vX.Y.Z`, exactly the tag | `<12-char sha>` | commit time, UTC |

`scripts/release/version.sh` derives the main-build version from
`git describe --tags --match 'v[0-9]*' --exclude 'v*-*'`, the nearest stable
release tag reachable from the commit:

| Nearest release tag | Main-build version | Example |
|---|---|---|
| none | `0.0.0-main+<12-char sha>` | `0.0.0-main+ad767dfd0c07` |
| `vX.Y.Z`, `N` commits back | `X.Y.(Z+1)-main.<N>+<12-char sha>` | `0.1.1-main.4+3f9c2a71b0de`, four commits after `v0.1.0` |

The second form is a semver pre-release of the next patch version: it sorts
above `vX.Y.Z` and below `vX.Y.(Z+1)`. A build of the tagged commit itself is
`X.Y.(Z+1)-main.0+<sha>` when it is not built from the tag. Pre-release tags
(`v1.0.0-rc1`) are never the base. The script needs the full history and
tags: it fails on a shallow clone rather than report `0.0.0`, which is why
the `image` job checks out with `fetch-depth: 0`.

For one tag, the image's server, the image's CLIs and the release binaries
report the same version, commit and date. The binaries themselves are not
byte-identical: the image and the release are separate builds, possibly with
different Go patch releases. Compare a binary against the `SHA256SUMS` it was
published with, not against the other build.

Builds from `main` never report a bare `main`. A main-build CLI (either form
above), which is what a server's `/install.sh` serves for a `main`
deployment, is not compared with releases: `redrop version` never warns
about it, and `redrop self-update` needs an explicit `--version` to replace
it with a release.

## Pull requests and the changelog

`CHANGELOG.md` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Every pull request records its user-visible change there when it is made,
so a release only renames the section. The `Pull request checks` workflow
(`.github/workflows/pr.yml`) enforces this on every pull request:

| Job | Permissions | Checks or does |
|---|---|---|
| `title` | `contents: read` | The title is a Conventional Commit: `type(scope)!: summary` with type `feat`, `fix`, `chore`, `docs`, `test`, `refactor`, `build`, `ci`, `style`, `perf` or `revert`; scope and `!` optional |
| `changelog` | `contents: read` | A pull request that changes anything outside `CHANGELOG.md` and `.github/` adds a `- ` entry under `## Unreleased`. Exempt: the `skip-changelog` label and Dependabot's pull requests |
| `label` | `pull-requests: write` | Adds the release-notes label the title implies, if missing |

Label a pull request `skip-changelog` when nothing a user or operator notices
changes: test-only, refactoring, CI or tooling work. Adding or removing the
label re-runs the check.

Release notes generated on a tag are grouped by `.github/release.yml`:
Features (`enhancement`), Fixes (`bug`), Dependencies (`dependencies`), Docs
(`documentation`) and Other. The `label` job maps `feat` to `enhancement`,
`fix` to `bug`, `docs` to `documentation`, and a `(deps)` scope to
`dependencies`; other types go to Other. It runs no repository code and
holds the only write token in the workflow. Pull requests from forks and
from Dependabot get a read-only token, so the job skips them; Dependabot
adds `dependencies` itself, and a maintainer labels a fork's pull request by
hand. The job only adds labels: after retitling, remove a stale one by hand.

PR titles, labels and authors reach the scripts only through `env`, never
through `${{ }}` inside `run:`.

## Trust model

What `SHA256SUMS` protects, and what it does not:

- `redrop self-update` takes both the binary and `SHA256SUMS` from the
  release's own asset list, over HTTPS. The checksum catches corruption,
  truncation, and a mismatched binary/sums pair. Every request, the release
  lookup included, must stay on HTTPS (loopback excepted, for tests), and so
  must every redirect it follows; at most 10 redirects are followed.
- Both files come from the same GitHub release, so the checksum does **not**
  protect against a replaced release: a stolen token with `contents: write`
  or a compromised maintainer account could upload a matching pair.
  Authenticity rests on HTTPS to GitHub and on GitHub account security.
- The installers (`/install.sh`, `/install.ps1`) have the same model with the
  redrop server as the root; `install.sh` keeps HTTPS through redirects when
  the server URL is HTTPS.

For an independent check, verify the build-provenance attestation. It binds
the binary's digest to this repository's workflow run on the tag:

```sh
gh attestation verify redrop-linux-amd64 --repo mrRedSun/redrop
sha256sum -c --ignore-missing SHA256SUMS
```

A pinned signing key for `SHA256SUMS`, verified by the CLI itself, is a
planned follow-up.

`REDROP_GITHUB_API` points `self-update` at another API root (a mirror, or a
local fake in tests). It must be HTTPS unless the host is loopback.

## Cutting vX.Y.Z

1. **Decide the version.** The project is pre-1.0: breaking API changes bump
   the minor, anything else the patch. `MinCLIVersion` in
   `internal/httpapi/api.go` (served as `min_cli_version`) makes older release
   CLIs warn; raise it only when the server stops working with them.
2. **Open the release-prep pull request.** From an up-to-date `main`:

   ```sh
   git fetch origin
   git switch -c release/vX.Y.Z origin/main
   scripts/release-prep.sh X.Y.Z            # date defaults to today, UTC
   git diff                                 # review CHANGELOG.md
   git commit -am "chore(release): prepare vX.Y.Z"
   ```

   `release-prep.sh` checks that `X.Y.Z` is plain semver above the newest
   release in the changelog and that `vX.Y.Z` exists neither locally nor on
   `origin`. It renames the Unreleased section to `## [X.Y.Z] - YYYY-MM-DD`
   under a fresh, empty `## [Unreleased]`, and adds or updates the compare
   links at the bottom. It does nothing else: no commit, tag or push. Read
   the section once more as a release reader would. Push the branch and open
   the pull request titled `chore(release): prepare vX.Y.Z`; it touches only
   `CHANGELOG.md`, so the changelog check passes without a label.
3. **Merge the release-prep pull request** through the normal flow, and wait
   for the merge commit's `CI and image` run on `main` to finish.
4. **Tag the merged commit on `main` and push the tag:**

   ```sh
   git fetch origin
   git tag -a vX.Y.Z -m "vX.Y.Z" origin/main
   git push origin vX.Y.Z
   ```

5. **Watch the tag's `CI and image` run** until `test`, `image`,
   `release-build` and `release-publish` are green.
6. **Verify the release.** The release page has six binaries, `SHA256SUMS`,
   attestations for the assets, and notes grouped into categories listing
   the PRs since the previous tag. Download one binary and verify it as in
   [Trust model](#trust-model). Check that the image tags agree:

   ```sh
   docker buildx imagetools inspect ghcr.io/mrredsun/redrop:vX.Y.Z
   docker buildx imagetools inspect ghcr.io/mrredsun/redrop:sha-<full commit>
   ```

   Both print the same `Digest:`. The tag run pushes `sha-<commit>` again,
   so it moves from the main run's build of that commit (stamped as a main
   build) to the tag run's build (stamped `vX.Y.Z`). That is why step 3
   waits for the main run: a main run finishing after the tag run would
   move `sha-<commit>` back.
7. **Deploy by tag and digest.** A release deployment pins
   `ghcr.io/mrredsun/redrop:vX.Y.Z@sha256:<digest>`, with the digest from
   step 6. The digest decides what runs; the tag makes the compose file,
   `docker ps` and `docker inspect -f '{{.Config.Image}}'` name the release.
   Deployments that track `main` keep pinning `sha-<commit>@<digest>`.

## If something goes wrong

Version tags are immutable: never delete and re-push a tag, or reuse a version
number for different bytes.

- **`test` fails on the tag:** nothing is published. Fix the problem on
  `main` and cut the next patch version (`vX.Y.Z+1`). The failed tag stays as
  a record and has no release.
- **`release-publish` fails after `release-build` succeeded** (a GitHub
  outage, for example): use **Re-run failed jobs** on the same run. The built
  `dist/` artifact is kept for 7 days, and the tag has not moved.
- **A published release is bad:** edit it on GitHub and tick *Set as a
  pre-release*, which takes it out of "latest" so `self-update` stops
  installing it, and add a note to its description. Then fix the problem and
  cut `vX.Y.Z+1`.
- **Rolling back a server deployment** does not involve new releases: repin
  the compose file to the previous `vA.B.C@<digest>` (or, for a `main`
  deployment, `sha-<commit>@<digest>`) image and redeploy.
  Users roll a CLI back with `redrop self-update --version vA.B.C`.

## Conventions

- Never build release artifacts on a developer machine. `ci.yml` is the only
  publisher, of images and of binaries.
- Every action is pinned by full commit SHA; Dependabot proposes bumps.
- Each job holds only the permissions in the tables above. Both workflows
  default to `contents: read`.
- Release names come from the tag. Generated notes may be edited by hand
  afterwards if the wording matters.
