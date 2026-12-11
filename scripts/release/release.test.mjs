// Tests for the release tooling: main-build version stamps, the PR title and
// changelog checks, and release-prep.sh. Each git case runs in a throwaway
// repository under the OS temp directory.
//   node --test scripts/release/*.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  addedEntries,
  checkChangelog,
  checkTitle,
  escapeCommandData,
  needsChangelog,
} from "./pr-checks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const VERSION_SH = join(here, "version.sh");
const PR_CHECKS = join(here, "pr-checks.mjs");
const RELEASE_PREP = resolve(here, "..", "release-prep.sh");

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// A clean environment: no inherited GIT_* variables or user config.
const gitEnv = {
  PATH: process.env.PATH,
  HOME: tmpdir(),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

function newRepo() {
  const dir = mkdtempSync(join(tmpdir(), "redrop-release-test-"));
  temps.push(dir);
  git(dir, "init", "-q", "-b", "main");
  return dir;
}

function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { env: gitEnv, encoding: "utf8" }).trim();
}

function commit(dir, n = 1) {
  for (let i = 0; i < n; i++) git(dir, "commit", "-q", "--allow-empty", "-m", "c");
  return git(dir, "rev-parse", "HEAD");
}

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", env: { ...gitEnv, ...opts.env }, cwd: opts.cwd });
}

describe("version.sh", () => {
  test("no tag: 0.0.0-main+<12-char sha>", () => {
    const dir = newRepo();
    const sha = commit(dir, 2);
    const r = run(VERSION_SH, [dir]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `0.0.0-main+${sha.slice(0, 12)}`);
  });

  test("N commits after vX.Y.Z: X.Y.(Z+1)-main.N+<sha>", () => {
    const dir = newRepo();
    commit(dir);
    git(dir, "tag", "-a", "v0.1.0", "-m", "v0.1.0");
    const sha = commit(dir, 3);
    const r = run(VERSION_SH, [dir]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `0.1.1-main.3+${sha.slice(0, 12)}`);
  });

  test("on the tagged commit itself a main build is main.0", () => {
    const dir = newRepo();
    const sha = commit(dir);
    git(dir, "tag", "v1.4.9"); // a lightweight tag counts too
    const r = run(VERSION_SH, [dir]);
    assert.equal(r.stdout.trim(), `1.4.10-main.0+${sha.slice(0, 12)}`);
  });

  test("prerelease and non-version tags are not a base", () => {
    const dir = newRepo();
    commit(dir);
    git(dir, "tag", "v0.1.0");
    commit(dir);
    git(dir, "tag", "v0.2.0-rc1");
    git(dir, "tag", "nightly");
    const sha = commit(dir);
    const r = run(VERSION_SH, [dir]);
    assert.equal(r.stdout.trim(), `0.1.1-main.2+${sha.slice(0, 12)}`);
  });

  test("the nearest release wins", () => {
    const dir = newRepo();
    commit(dir);
    git(dir, "tag", "v0.1.0");
    commit(dir);
    git(dir, "tag", "v0.2.0");
    const sha = commit(dir);
    assert.equal(run(VERSION_SH, [dir]).stdout.trim(), `0.2.1-main.1+${sha.slice(0, 12)}`);
  });

  test("a malformed v tag fails clearly instead of guessing", () => {
    const dir = newRepo();
    commit(dir);
    git(dir, "tag", "v1.2");
    commit(dir);
    const r = run(VERSION_SH, [dir]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not vX\.Y\.Z/);
  });

  test("a shallow clone fails instead of reporting 0.0.0", () => {
    const src = newRepo();
    commit(src);
    git(src, "tag", "v0.1.0");
    commit(src, 2);
    const dst = mkdtempSync(join(tmpdir(), "redrop-release-test-"));
    temps.push(dst);
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${src}`, dst], { env: gitEnv });
    const r = run(VERSION_SH, [dst]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /shallow/);
  });
});

describe("PR title check", () => {
  for (const [title, label] of [
    ["feat(web): publish artifacts by drag and drop", "enhancement"],
    ["feat: designed HTML emails", "enhancement"],
    ["fix(demo): never treat another listener as redrop", "bug"],
    ["fix(deps): build with Go 1.26.12", "dependencies"],
    ["chore(deps): bump the npm-minor-patch group in /web", "dependencies"],
    ["chore(deps-dev): bump vitest", "dependencies"],
    ["docs: add screenshot-led README", "documentation"],
    ["test(e2e): open the no-JS intake page in a tab of its own", ""],
    ["chore(release): bump version to 0.1.0", ""],
    ["refactor!: drop the legacy slug format", ""],
    ["build: pin node", ""],
    ["ci: run shellcheck", ""],
    ["style: gofmt", ""],
    ["perf(store): batch inserts", ""],
    ["revert: feat(web): drag and drop", ""],
  ]) {
    test(`accepts ${JSON.stringify(title)}`, () => {
      const r = checkTitle(title);
      assert.equal(r.ok, true, r.error);
      assert.equal(r.label, label);
    });
  }

  for (const title of [
    "",
    "Add MIT license",
    "Release process: real versions",
    "feat:missing space",
    "feat : space before colon",
    "Feat: capitalised type",
    "feature: unknown type",
    "feat(): empty scope",
    "feat(Web): upper-case scope",
    "feat: ",
    "feat: trailing space ",
    'Revert "feat: x"',
    "fix: a\nsecond line",
  ]) {
    test(`rejects ${JSON.stringify(title)}`, () => {
      const r = checkTitle(title);
      assert.equal(r.ok, false);
      assert.match(r.error, /.+/);
    });
  }

  test("CLI writes the label to GITHUB_OUTPUT and reads the title only from env", () => {
    const dir = mkdtempSync(join(tmpdir(), "redrop-release-test-"));
    temps.push(dir);
    const out = join(dir, "output");
    writeFileSync(out, "");
    const ok = run("node", [PR_CHECKS, "title"], {
      env: { PR_TITLE: "fix(cli): $(touch pwned) `id`", GITHUB_OUTPUT: out },
      cwd: dir,
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(readFileSync(out, "utf8"), "label=bug\n");
    assert.throws(() => statSync(join(dir, "pwned")));

    const bad = run("node", [PR_CHECKS, "title"], {
      env: { PR_TITLE: "oops\n::warning::injected", GITHUB_OUTPUT: out },
    });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^::error title=PR title::/);
    assert.equal(bad.stderr.trim().split("\n").length, 1, "the title cannot start a new workflow command");
    assert.match(bad.stderr.split("\n")[0], /injected/);
  });

  test("escapeCommandData", () => {
    assert.equal(escapeCommandData("a%b\r\nc"), "a%25b%0D%0Ac");
  });
});

const BASE_CHANGELOG = `# Changelog

## Unreleased

### Added

- Existing entry. (#1)

## [0.1.0] - 2026-12-01

- Old entry. (#0)
`;

describe("changelog check", () => {
  test("needsChangelog", () => {
    assert.equal(needsChangelog(["CHANGELOG.md"]), false);
    assert.equal(needsChangelog([".github/workflows/ci.yml", "CHANGELOG.md"]), false);
    assert.equal(needsChangelog([]), false);
    assert.equal(needsChangelog(["README.md"]), true);
    assert.equal(needsChangelog(["cmd/redrop/main.go", ".github/release.yml"]), true);
  });

  test("addedEntries finds new bullets under Unreleased only", () => {
    const head = BASE_CHANGELOG.replace("- Existing entry. (#1)", "- Existing entry. (#1)\n- New thing. (#2)");
    assert.deepEqual(addedEntries(BASE_CHANGELOG, head), ["- New thing. (#2)"]);
    // A line added under a released version does not count.
    const old = BASE_CHANGELOG.replace("- Old entry. (#0)", "- Old entry. (#0)\n- Sneaky. (#3)");
    assert.deepEqual(addedEntries(BASE_CHANGELOG, old), []);
    // Nor does prose, or a heading.
    const prose = BASE_CHANGELOG.replace("### Added", "### Added\n\nSome prose.\n\n### Fixed");
    assert.deepEqual(addedEntries(BASE_CHANGELOG, prose), []);
    // A duplicate of an existing line is still a new entry.
    const dup = BASE_CHANGELOG.replace("- Existing entry. (#1)", "- Existing entry. (#1)\n- Existing entry. (#1)");
    assert.deepEqual(addedEntries(BASE_CHANGELOG, dup), ["- Existing entry. (#1)"]);
    // A bracketed heading and a missing base file work too.
    const bracketed = BASE_CHANGELOG.replace("## Unreleased", "## [Unreleased]");
    assert.deepEqual(addedEntries("", bracketed), ["- Existing entry. (#1)"]);
    // No Unreleased section: nothing added.
    assert.deepEqual(addedEntries(BASE_CHANGELOG, "# Changelog\n"), []);
  });

  function prRepo({ changelog, files }) {
    const dir = newRepo();
    writeFileSync(join(dir, "CHANGELOG.md"), BASE_CHANGELOG);
    writeFileSync(join(dir, "main.go"), "package main\n");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "base");
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
    if (changelog !== undefined) writeFileSync(join(dir, "CHANGELOG.md"), changelog);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "--allow-empty", "-m", "pr");
    return dir;
  }

  const withEntry = BASE_CHANGELOG.replace("- Existing entry. (#1)", "- Existing entry. (#1)\n- New thing. (#2)");

  function check(dir, author = "someone", labels = []) {
    return checkChangelog({
      author,
      labels,
      baseRef: "HEAD^1",
      headRef: "HEAD",
      git: (args) => execFileSync("git", ["-C", dir, ...args], { env: gitEnv, encoding: "utf8" }),
    });
  }

  test("code change without an entry fails", () => {
    const r = check(prRepo({ files: { "main.go": "package main // x\n" } }));
    assert.equal(r.ok, false);
    assert.match(r.message, /skip-changelog/);
  });

  test("code change with an entry passes", () => {
    const r = check(prRepo({ changelog: withEntry, files: { "main.go": "package main // x\n" } }));
    assert.equal(r.ok, true, r.message);
  });

  test("docs change without an entry fails", () => {
    assert.equal(check(prRepo({ files: { "README.md": "hi\n" } })).ok, false);
  });

  test("skip-changelog label and Dependabot pass", () => {
    const dir = prRepo({ files: { "main.go": "package main // x\n" } });
    assert.equal(check(dir, "someone", ["bug", "skip-changelog"]).ok, true);
    assert.equal(check(dir, "dependabot[bot]").ok, true);
    assert.equal(check(dir, "dependabot").ok, false, "only the bot account is exempt");
  });

  test("CI-only and changelog-only changes pass", () => {
    assert.equal(check(prRepo({ files: { ".github/x.yml": "a: 1\n" } })).ok, true);
    const prep = BASE_CHANGELOG.replace("## Unreleased", "## [Unreleased]\n\n## [0.2.0] - 2026-12-11");
    assert.equal(check(prRepo({ changelog: prep, files: {} })).ok, true);
  });

  test("CLI reads author and labels from env and rejects malformed labels", () => {
    const dir = prRepo({ files: { "main.go": "package main // x\n" } });
    const fail = run("node", [PR_CHECKS, "changelog"], { cwd: dir, env: { PR_AUTHOR: "a", PR_LABELS: "[]" } });
    assert.equal(fail.status, 1);
    assert.match(fail.stderr, /^::error file=CHANGELOG\.md,title=Changelog::/);
    const skip = run("node", [PR_CHECKS, "changelog"], {
      cwd: dir,
      env: { PR_AUTHOR: "a", PR_LABELS: '["skip-changelog"]' },
    });
    assert.equal(skip.status, 0, skip.stderr);
    const bad = run("node", [PR_CHECKS, "changelog"], { cwd: dir, env: { PR_AUTHOR: "a", PR_LABELS: '"x"' } });
    assert.notEqual(bad.status, 0);
  });
});

describe("release-prep.sh", () => {
  const CHANGELOG = `# Changelog

Intro.

## Unreleased

### Added

- Thing one. (#2)

### Fixed

- Thing two. (#3)
`;

  function prepRepo(changelog = CHANGELOG, { origin = false } = {}) {
    const dir = newRepo();
    writeFileSync(join(dir, "CHANGELOG.md"), changelog);
    chmodSync(join(dir, "CHANGELOG.md"), 0o644);
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "c");
    if (origin) {
      const bare = mkdtempSync(join(tmpdir(), "redrop-release-test-"));
      temps.push(bare);
      git(bare, "init", "-q", "--bare");
      git(dir, "remote", "add", "origin", bare);
      git(dir, "push", "-q", "origin", "main");
    }
    return dir;
  }

  const prep = (dir, ...args) => run(RELEASE_PREP, args, { cwd: dir });
  const read = (dir) => readFileSync(join(dir, "CHANGELOG.md"), "utf8");

  test("first release: section, fresh Unreleased, links", () => {
    const dir = prepRepo();
    const r = prep(dir, "0.1.0", "2026-12-11");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      read(dir),
      `# Changelog

Intro.

## [Unreleased]

## [0.1.0] - 2026-12-11

### Added

- Thing one. (#2)

### Fixed

- Thing two. (#3)

[Unreleased]: https://github.com/mrRedSun/redrop/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/mrRedSun/redrop/releases/tag/v0.1.0
`,
    );
    assert.equal(statSync(join(dir, "CHANGELOG.md")).mode & 0o777, 0o644, "mode is kept");
    assert.equal(git(dir, "tag", "--list"), "", "no tag is created");
    assert.equal(git(dir, "status", "--porcelain"), "M CHANGELOG.md", "only CHANGELOG.md changes");
  });

  test("second release: compare link from the previous one, old links kept", () => {
    const dir = prepRepo();
    assert.equal(prep(dir, "0.1.0", "2026-12-11").status, 0);
    const next = read(dir).replace("## [Unreleased]\n", "## [Unreleased]\n\n### Changed\n\n- Thing three. (#4)\n");
    writeFileSync(join(dir, "CHANGELOG.md"), next);
    const r = prep(dir, "0.2.0", "2027-01-05");
    assert.equal(r.status, 0, r.stderr);
    const text = read(dir);
    assert.match(text, /## \[Unreleased\]\n\n## \[0\.2\.0\] - 2027-01-05\n\n### Changed\n\n- Thing three\. \(#4\)\n\n## \[0\.1\.0\] - 2026-12-11\n/);
    assert.ok(
      text.endsWith(
        "\n[Unreleased]: https://github.com/mrRedSun/redrop/compare/v0.2.0...HEAD\n" +
          "[0.2.0]: https://github.com/mrRedSun/redrop/compare/v0.1.0...v0.2.0\n" +
          "[0.1.0]: https://github.com/mrRedSun/redrop/releases/tag/v0.1.0\n",
      ),
      text,
    );
    assert.equal(text.match(/^\[Unreleased\]: /gm).length, 1);
  });

  for (const [args, re] of [
    [[], /usage/],
    [["v0.1.0"], /without a v/],
    [["0.1"], /X\.Y\.Z/],
    [["0.1.0-rc1"], /suffix/],
    [["01.1.0"], /X\.Y\.Z/],
    [["0.1.0", "11/12/2026"], /YYYY-MM-DD/],
    [["0.1.0", "2026-13-01"], /calendar/],
    [["0.1.0", "2026-12-11", "extra"], /usage/],
  ]) {
    test(`rejects ${JSON.stringify(args)}`, () => {
      const dir = prepRepo();
      const r = prep(dir, ...args);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, re);
      assert.equal(read(dir), CHANGELOG, "the changelog is untouched");
    });
  }

  test("refuses an existing local tag", () => {
    const dir = prepRepo();
    git(dir, "tag", "v0.1.0");
    const r = prep(dir, "0.1.0");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /already exists locally/);
  });

  test("refuses a tag that exists only on origin, accepts a free one", () => {
    const dir = prepRepo(CHANGELOG, { origin: true });
    git(dir, "tag", "v0.1.0");
    git(dir, "push", "-q", "origin", "v0.1.0");
    git(dir, "tag", "-d", "v0.1.0");
    const r = prep(dir, "0.1.0");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /exists on origin/);
    assert.equal(prep(dir, "0.1.1", "2026-12-11").status, 0);
  });

  test("refuses an unreachable origin", () => {
    const dir = prepRepo();
    git(dir, "remote", "add", "origin", join(dir, "no-such-remote"));
    const r = prep(dir, "0.1.0");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /cannot list tags/);
  });

  test("refuses an empty Unreleased, a duplicate section and a lower version", () => {
    let dir = prepRepo("# Changelog\n\n## Unreleased\n\n## [0.1.0] - 2026-12-01\n\n- x\n");
    assert.match(prep(dir, "0.2.0").stderr, /no entries/);

    dir = prepRepo(CHANGELOG + "\n## [0.1.0] - 2026-12-01\n\n- x\n");
    assert.match(prep(dir, "0.1.0").stderr, /already has a section/);
    assert.match(prep(dir, "0.0.9").stderr, /not above/);

    dir = prepRepo("# Changelog\n\n- x\n");
    assert.match(prep(dir, "0.1.0").stderr, /exactly one/);
  });
});
