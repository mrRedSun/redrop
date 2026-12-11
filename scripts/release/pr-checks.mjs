#!/usr/bin/env node
// Pull-request checks run by .github/workflows/pr.yml:
//
//   node scripts/release/pr-checks.mjs title      PR_TITLE
//   node scripts/release/pr-checks.mjs changelog  PR_AUTHOR, PR_LABELS, [BASE_REF, HEAD_REF]
//
// Every input comes from the environment, never from the command line, so a
// PR title or label can never become shell syntax. `title` writes the
// release-notes label for the title's type to $GITHUB_OUTPUT (label=...).
// `changelog` compares BASE_REF (default HEAD^1, the base side of a
// pull_request merge commit) with HEAD_REF (default HEAD).
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const TITLE_TYPES = [
  "feat", "fix", "chore", "docs", "test", "refactor",
  "build", "ci", "style", "perf", "revert",
];

// type, optional (scope), optional ! for a breaking change, ": ", a summary.
const TITLE_RE = new RegExp(
  `^(${TITLE_TYPES.join("|")})(\\(([a-z0-9][a-z0-9._/-]*)\\))?(!)?: (\\S.*)$`,
);

// Labels .github/release.yml groups release notes by. A type without an
// entry lands in "Other".
const LABEL_FOR_TYPE = { feat: "enhancement", fix: "bug", docs: "documentation" };
const DEPENDENCY_SCOPES = new Set(["deps", "deps-dev"]);

export const SKIP_LABEL = "skip-changelog";
export const DEPENDABOT = "dependabot[bot]";

export function checkTitle(title) {
  const m = TITLE_RE.exec(title ?? "");
  if (!m) {
    return {
      ok: false,
      error:
        `PR title ${JSON.stringify(title ?? "")} is not a Conventional Commit title. ` +
        `Use "<type>(<optional scope>): <summary>" with type one of ${TITLE_TYPES.join(", ")}; ` +
        `for example "feat(web): add rating export" or "chore(deps): bump vite".`,
    };
  }
  const [, type, , scope, bang, summary] = m;
  if (summary.trim() !== summary) {
    return { ok: false, error: "PR title summary has trailing whitespace" };
  }
  let label = LABEL_FOR_TYPE[type] ?? "";
  if (DEPENDENCY_SCOPES.has(scope)) label = "dependencies";
  return { ok: true, type, scope: scope ?? "", breaking: Boolean(bang), label };
}

// Files whose change alone does not need a changelog line: the changelog
// itself (a release-prep or curation PR) and CI/repository configuration.
export function needsChangelog(files) {
  return files.some((f) => f !== "CHANGELOG.md" && !f.startsWith(".github/"));
}

const UNRELEASED_RE = /^## \[?Unreleased\]?\s*$/i;

// The lines of the Unreleased section, heading excluded; null without one.
export function unreleasedSection(text) {
  const lines = (text ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => UNRELEASED_RE.test(l));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = lines.length;
  // Link reference definitions at the end of the file are not entries.
  return lines.slice(start + 1, end).filter((l) => !/^\[[^\]]+\]: /.test(l));
}

// The entry lines ("- ..." bullets) in head's Unreleased section that base's
// does not have. A rewritten entry counts as added.
export function addedEntries(baseText, headText) {
  const head = unreleasedSection(headText);
  if (head === null) return [];
  const base = new Map();
  for (const l of unreleasedSection(baseText) ?? []) base.set(l, (base.get(l) ?? 0) + 1);
  const added = [];
  for (const l of head) {
    const n = base.get(l) ?? 0;
    if (n > 0) base.set(l, n - 1);
    else if (/^\s*[-*] \S/.test(l)) added.push(l.trim());
  }
  return added;
}

function parseLabels(raw) {
  if (!raw) return [];
  const v = JSON.parse(raw);
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
    throw new Error("PR_LABELS must be a JSON array of label names");
  }
  return v;
}

// Decide the changelog check. git is a function (args) => stdout.
export function checkChangelog({ author, labels, baseRef, headRef, git }) {
  if (author === DEPENDABOT) {
    return { ok: true, message: "Dependabot pull request: no changelog line needed." };
  }
  if (labels.includes(SKIP_LABEL)) {
    return { ok: true, message: `Labelled ${SKIP_LABEL}: no changelog line needed.` };
  }
  const files = git(["diff", "--name-only", "--no-renames", baseRef, headRef])
    .split("\n").filter(Boolean);
  if (!needsChangelog(files)) {
    return { ok: true, message: "Only CHANGELOG.md or .github/ changed: no changelog line needed." };
  }
  const show = (ref) => {
    try {
      return git(["show", `${ref}:CHANGELOG.md`]);
    } catch {
      return "";
    }
  };
  const added = addedEntries(show(baseRef), show(headRef));
  if (added.length === 0) {
    return {
      ok: false,
      message:
        "This pull request changes code or docs but adds no entry under \"## Unreleased\" " +
        "in CHANGELOG.md. Add a line there (one per user-visible change, with the PR number), " +
        `or label the pull request ${SKIP_LABEL} when nothing user-visible changes.`,
    };
  }
  // The entries themselves are not echoed: log lines are parsed for
  // workflow commands.
  return { ok: true, message: `${added.length} changelog entr${added.length === 1 ? "y" : "ies"} added under Unreleased.` };
}

// Escape a workflow-command message so PR-controlled text cannot end the
// command or start another one.
export function escapeCommandData(s) {
  return String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function main(argv, env) {
  const cmd = argv[0];
  if (cmd === "title") {
    const r = checkTitle(env.PR_TITLE);
    if (!r.ok) {
      console.error(`::error title=PR title::${escapeCommandData(r.error)}`);
      return 1;
    }
    console.log(`Title OK: type ${r.type}${r.scope ? `, scope ${r.scope}` : ""}, label ${r.label || "(none: Other)"}`);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `label=${r.label}\n`);
    return 0;
  }
  if (cmd === "changelog") {
    const git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const r = checkChangelog({
      author: env.PR_AUTHOR ?? "",
      labels: parseLabels(env.PR_LABELS),
      baseRef: env.BASE_REF || "HEAD^1",
      headRef: env.HEAD_REF || "HEAD",
      git,
    });
    if (!r.ok) {
      console.error(`::error file=CHANGELOG.md,title=Changelog::${escapeCommandData(r.message)}`);
      return 1;
    }
    console.log(r.message);
    return 0;
  }
  console.error("usage: pr-checks.mjs title|changelog (inputs from the environment)");
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2), process.env);
}
