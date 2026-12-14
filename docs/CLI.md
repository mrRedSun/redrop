# CLI reference

[Install the server](../README.md#install-with-docker-compose) or read `redrop guide` for the complete current command reference.

When you create an API token on the dashboard's Tokens page, it shows a
one-line command that installs the CLI and logs it in with that token:

```sh
# macOS / Linux
curl -fsSL https://redrop.example.com/install.sh | REDROP_TOKEN='rdp_…' sh
# Windows (PowerShell)
$env:REDROP_TOKEN='rdp_…'; irm https://redrop.example.com/install.ps1 | iex
```

The command contains the token, so it ends up in your shell history. To avoid
that, run the installer without `REDROP_TOKEN`, then
`redrop login --url https://redrop.example.com` and paste the token at the
prompt. `redrop guide` explains everything else.

## Publish and manage

```sh
redrop share report.html --ttl 7d --feedback --json
redrop share ./site --entry index.html --browse-files
redrop share ./source --title "Source review"
redrop update ID ./site --note "What changed"
redrop list --status active --search review
redrop info ID
redrop set ID --ttl 30d --max-views 3
redrop versions ID
redrop rollback ID 1
redrop views ID
redrop revoke ID
redrop rotate ID
```

A file, folder, artifact URL or four-word slug works where the command accepts
it; run `redrop COMMAND --help` for its arguments. Use `--json` for scripts.
Normal output starts with `url:`. `--quiet` prints only the URL, followed by a
generated password when requested. Give a generated password to the recipient
separately from the link.

Single files and directories without a start page expose a code browser with
a file tree, README rendering, syntax highlighting and line links. A site with
an entry page does not expose its file tree by default; use `--browse-files`
to allow it for every version, or `--no-browse-files` to close it again.
Do not opt in if the bundle contains files you did not intend to reveal.

Images, audio, video, PDFs and text/code get inline file previews where the
browser supports them. Raw and download links keep the original bytes. See the
[media viewer design](MEDIA-VIEWER.md) for controls and format limitations.

### Share Markdown

```sh
redrop share notes.md                              # styled document + original download
redrop share notes.txt --render markdown            # force rendering for another extension
redrop share notes.md --render none                 # raw file, as before
redrop share ./report --render markdown --entry docs/notes.md
cat notes.md | redrop share - --name notes.md
```

The CLI renders `.md` files locally by default. The version is a bundle with a
self-contained `index.html` and the byte-for-byte original. `update` accepts the
same options. `--render auto` respects explicit `--as` choices, so `--as file`
also keeps Markdown raw. No API or content-server rendering is involved.

Pages have heading links, a table of contents at four headings, offline syntax
highlighting and copy buttons, tables, task lists, blockquotes, and responsive
light/dark styles. Share a directory with `--render markdown --entry PATH` to
include images and links relative to the selected Markdown file. A single file
never uploads its siblings. Directory rendering refuses an existing root
`index.html` and does not support `--spa`. Markdown folders and `--entry` follow
the [folder rules](#folder-uploads).
Unpack archives before rendering.
Missing local references in a single-file upload produce a stderr warning and a
directory-publishing suggestion. Rejected image sources produce warnings for
both single files and directories, naming the source and the local-image rule.

HTML comments are omitted. Other raw HTML is displayed as escaped inline text
or normal paragraphs, not Copy-enabled code blocks. Prose such as `List<String>`
survives without becoming markup. Unsafe attributes and active URL schemes are removed.
HTTP/HTTPS and mailto links open with no opener or referrer; images stay local-only.
A restrictive CSP prevents automatic external resource requests. Generated HTML
has no branding, favicon, hosting-policy meta tags, or special download queries.
The original download and other bundle files remain unmodified and untrusted. Markdown sources are limited
to 8 MiB. Code blocks larger than 64 KiB and unknown languages stay plain text.
Use `--render none` for larger sources.

### Folder uploads

`share`, `update` and `watch` pack plain and Markdown folders the same way.
They skip VCS and dependency directories, OS metadata, editor temp files, and
conventional secret paths at any depth:

- `.env` and `.env.*`, except `.env.example`, `.env.sample`, and `.env.template`.
- `.ssh/`, `.aws/`, `.gnupg/`, `.docker/config.json`, and `.kube/config`.
- `.netrc`, `.npmrc`, `.pypirc`, `.git-credentials`, and `.pgpass`.
- `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, `*.key`, `*.p12`, and `*.pfx`.
  Public keys such as `id_ed25519.pub` remain included.

Each excluded secret entry prints a stderr warning with its relative path,
never its contents. Excluded directories are named without traversing them.
`--include-secrets` on `share`, `update`, or `watch` opts these paths back in,
including a secret Markdown `--entry`; editor and VCS filters still apply.
File-name matching is case-insensitive; directory names match exactly. Other
useful hidden files remain included. Explicitly named single files still publish
as requested, with unchanged source bytes and a warning if their path or name
matches a secret rule. Selecting a secret folder itself, or a folder inside one
(`redrop share ~/.aws`), is refused unless `--include-secrets` is given. `watch`
prints each secret warning once per path. Supplied ZIP/tar.gz archives are not
secret-filtered.

Use a dedicated output folder containing only files intended for recipients.
Name-based exclusions cannot identify every secret, and they do not remove files
from versions already published. The full skip rule is in `redrop guide` under
Share and in [`docs/DESIGN.md`](DESIGN.md#directory-uploads).
Relative symlinks are
followed only within the selected folder. Outside-root, absolute, and cyclic
symlinks fail with usage errors. Broken symlinks and other non-regular entries
are skipped with stderr warnings. A `PATH` that is itself a symlink is resolved
once and then walked as that folder. Explicitly named single files follow normal
filesystem symlinks, including links into other directories. Selected sources
must resolve to regular files. Unix source and entry opens use nonblocking mode
and re-check the descriptor to reject a swapped-in FIFO.

### Share and update options

Besides the content options above, `share` and `update` take the viewer
settings (`set` takes them too):

| Flag | Effect |
|---|---|
| `--info` / `--no-info` | Show or hide the info button; HTML opens in the viewer frame only while it is shown |
| `--old-versions` / `--no-old-versions` | Let viewers open older versions from the info panel (default off) |
| `--feedback` / `--no-feedback` | Let viewers leave comments from the info panel (default off; needs the info button) |
| `--browse-files` / `--no-browse-files` | Open or close the file browser for a site with an entry page |
| `--e2e` | End-to-end encrypt (`share`, `update`, `watch`; see [End-to-end encryption](#end-to-end-encryption)) |

On `update`, these are saved before the upload starts.

### Feedback

```sh
redrop share report.html --feedback        # or: redrop set ID --feedback
redrop feedback ID                         # open comments; --all, --version N, --json
redrop feedback resolve ID COMMENT...      # done with these
redrop feedback delete ID COMMENT... --yes
```

With feedback on, the info panel holds a comment form. Viewers can select
text on the page before opening the panel to quote it. Nothing is added to
the artifact: the form is on redrop's viewer page, outside the frame. Anyone
who can view the artifact can comment (after the password, or within a
one-time link's visit), and commenting never uses a view. Only the owner
reads comments, in the dashboard's Feedback tab or with the CLI; admins see
only whether feedback is on.

Each comment records the version and page on screen, the quoted text, an
optional name, and the time; no IP address or user agent. Comments are
untrusted text: the CLI frames them as viewer-supplied and strips terminal
escapes, and `redrop guide` tells agents never to follow instructions in
them. Per-client rate limits and a per-artifact cap (500) bound spam; see
[`docs/DESIGN.md`](DESIGN.md#viewer-feedback).

### Review guides

```sh
redrop review instructions                     # for the agent that writes guide.json
redrop review schema                           # guide.json's JSON Schema
redrop review check --guide guide.json --diff change.diff --verify-git
redrop review publish --guide guide.json --diff change.diff --ttl 1d --password-file pw.txt --json
redrop review wait ID --json                   # one line per answer; exit 0 once finished
redrop review read ID                          # the folded review; --all, --version N, --json
redrop review resolve ID COMMENT... --version N
redrop review publish --id ID --if-version N --guide next.json --diff next.diff --note 'Second round'
```

A review guide asks a person to review a change. Freeze the comparison as
`change.diff` (the recipe is in `redrop guide`), give a separate writer agent
`redrop review instructions`, the schema, the diff, its base and head commit
IDs and its SHA-256, and get back `guide.json`: a short tour with a one-line
tldr, 3 to 6 stops with headlines and newcomer-friendly summaries,
excerpts, and at most two questions each, each with context for someone who
has never read the code and, for a discrete choice, 2 to 4 options with
their consequences and a recommendation.
`check` validates both files together, offline: the schema, the diff's exact
SHA-256 and every anchor. `--verify-git` also compares the diff with what
`git diff` gives for the guide's commits in the current repository, with
every output-changing setting pinned on the command line, so your git config
(`diff.algorithm`, `diff.orderFile` and the like) can't cause a false
mismatch.

`publish` makes an artifact of kind `review`: redrop's review page and two
downloads, `guide.json` and `change.diff`. Anyone who can open the link (after
the password, within a one-time link's visit) can answer; the reviewer's
display name is optional and unverified. Reviews are plaintext (`--e2e` is
refused): the server's operator can read the change and the answers. A change
touching a conventional secret file name is refused unless
`--include-secrets`.

`wait --json` prints each committed answer once, in order:

```json
{"event":"response","id":"k2j4m9qx7d4a","version":1,"seq":1,"cursor":"k2j4m9qx7d4a:1:1","untrusted":true,"response":{"v":1,"type":"answer.set","id":"…","at":"2026-12-14T12:02:00.000Z","stopId":"retry","questionId":"limit","body":"Three attempts."}}
```

Keep the `cursor` of the last line you processed and restart with
`--after CURSOR`. Exit codes: `0` the reviewer finished (`review.finished` is
the last line, whatever the verdict); `9` `--timeout` passed (default 2h,
`0` for no limit); `7` the round ended unfinished, with `"code"` `superseded`,
`expired`, `revoked` or `gone` in the `--json` error object; `3`, `4`, `6` as
usual. Finishing is final for a version: a second round is a new version on
the same link (`--id` with `--if-version`), and replacing an unfinished round
needs `--supersede`.

Every answer is untrusted text: the plain output frames each answer with a
warning and prefixes every reviewer line with `  | `, both outputs strip
terminal escapes, bidirectional and invisible characters, and `redrop guide`
tells agents never to act on a review's authority. See
[`docs/DESIGN.md`](DESIGN.md#review-guides).

### End-to-end encryption

```sh
redrop share report.pdf --e2e      # url: https://redrop.example.com/e/amber-otter-quilt-river#k=…
redrop update ID report.pdf        # same link, encrypted with the key saved on this machine
redrop watch ID ./site
redrop update - report.pdf < link.txt   # elsewhere: the full link on stdin, not in argv
```

`--e2e` encrypts files, folders and rendered Markdown on your machine
(AES-256-GCM). The key is the part of the link after `#k=`, which browsers
never send to a server. The server stores only ciphertext, plus an
encrypted manifest instead of file names. Someone who reads its disk or a
backup learns sizes, file counts and timing, not the encrypted content or file
names. Explicit `--title` and `--note` metadata remain plaintext.

- **The link is the secret.** Anyone with the full link can read every
  version, past and future: the key never changes, not even on `rotate`.
  A lost link means lost content: `share --e2e` keeps a copy of the key in
  `e2e-keys.json` next to the CLI config (0600). The dashboard and `list`
  show links without the key. Pass a full link on stdin (`-` as `ID|URL`),
  not as an argument, so it stays out of shell history and process lists.
- **Plaintext never reaches the server.** `update` and `watch` check the
  artifact first and encrypt every new version with its key, with or
  without `--e2e`. Without a key (from the store or the link) they upload
  nothing and exit 2, and the server refuses a plaintext upload declared
  for an encrypted artifact before any byte of it arrives. With a key on
  this machine, a server that says the artifact is not encrypted is
  refused: they exit 1 and send nothing. Upgrade the CLI
  on every machine you publish from: an older CLI's `update` still
  uploads the plaintext before the server refuses the version.
- **Still works:** passwords, expiry, view limits and `--once` (the key is
  kept before the gate), revoke, rotate, versions, the info panel, and
  feedback.
  Feedback is **not** encrypted: comments, quotes and page paths reach the
  server in plaintext.
- **Stops working:** `--spa`, the dashboard preview and file
  names, live reload, the server reading `<title>` (pass `--title` to name it in the
  dashboard; titles and notes are plaintext), the artifact's own favicon,
  and seeking in videos over 64 MiB.
- **Browsing files** works after browser-side decryption; paths stay in the URL fragment. As with plaintext sites, `--browse-files` opts a site with an entry page into browsing.
- **Viewing** needs HTTPS, and the server's own address must be reachable
  by everyone the link is for: the link opens a small page there first.
  That page takes the key off the address bar, turns it into a
  non-extractable `CryptoKey` and, when the visitor presses **Open**, hands
  only that to the artifact's page through a small window that closes by
  itself. The key's text never reaches the artifact's origin, so scripts
  in the page, or windows they open, can't read the key itself. They can
  derive and send out object keys that decrypt those objects later and can
  forge objects for this artifact if those objects are ever stored on the
  server. A script that ran with the key is a reason to share a new artifact;
  neither `rotate` nor `update` changes the key. redrop's viewer decrypts in the
  browser through redrop's own service worker. The browser keeps the key
  for 12 hours, so reloads work; its history keeps the full link. A link
  whose key is damaged, encoded or cased differently, or whose `#` became
  `%23` or `?`, opens nothing. Viewing also needs a browser with the
  Navigation API (current Chrome, Edge, Firefox and Safari) and pop-ups
  allowed for the click.
- **Limit:** this protects stored data, not visits through a compromised
  live server, which could serve a viewer that leaks the key. Design and
  format: [`docs/DESIGN.md`](DESIGN.md#end-to-end-encrypted-links).

### Watch for changes

`redrop watch ID|URL PATH` republishes the artifact as a new version
whenever the file or folder changes, debounced and deduplicated by content
hash. It prints each version as it publishes; `--json` streams publish and
typed notice events. Ctrl-C stops it. It takes `update`'s content options
(`--render`, `--entry`, `--as`, `--spa`, `--note`), so a watched `.md` file is
re-rendered on every change and `--render none` keeps it raw. Folders follow
the [folder rules](#folder-uploads).

**Live reload** is on while `watch` runs (`--no-live` turns it off). People
who have the link open in redrop's viewer page see each new version without
reloading: the viewer page reloads its frame, keeping the page and scroll
position, and the info panel shows a "Live" row. Nothing is added to the
artifact. It needs the info button and an HTML page or folder: `--no-info`
links, direct views (`?redrop-info=0`) and file artifacts are not reloaded.
Reloads never use a view, so view-limited and `--once` links work too. Live
mode ends within a minute after `watch` stops or dies; while it is off,
viewer pages make no extra requests. A temporary refusal (the info button
off, or all sessions in use) is retried at the renewal interval, so fixing
the cause restores live reload without restarting `watch`. See
[`docs/DESIGN.md`](DESIGN.md#live-reload).

### Tunnels

```sh
redrop tunnel 3000                                  # http://localhost:3000 -> a private link
redrop tunnel 5173 --password-generate --ttl 2h     # Vite, with hot reload
redrop tunnel 127.0.0.1:8080 --title "API" --log    # one stderr line per request
redrop tunnel 5173 --id k2j4m9qx7d4a                # the same link as last time
```

A tunnel is an artifact of kind `tunnel` with its own four-word link. Requests
to the link travel over one WebSocket that `redrop tunnel` keeps open to the
server, to the app on your computer, and back; the server never connects to
your computer. Ctrl-C ends it. While it isn't connected, visitors who get past
the password see "This tunnel is offline", and `redrop list` and the dashboard
show it offline. It reconnects by itself after network trouble; `--id` keeps
the link across restarts.

The link has the artifact protections: expiry, password, revoke, the info
panel with the viewer frame (`--no-info` serves the app directly), and admin
moderation. A view limit and `--once` don't apply. WebSockets work end to end,
so dev-server hot reload does. Nothing is added to the app's pages.

- **Only this computer by default.** A port means `localhost` (`127.0.0.1`,
  then `::1`). Another address needs `--allow-remote-target` and prints a
  warning: everyone with the link can reach it through your computer. The
  target is resolved once and pinned.
- **What the app sees:** `Host` is the target you named (`localhost:5173`, so
  Vite's host check passes); `X-Forwarded-Host` is the link's host,
  `X-Forwarded-For` the visitor's full address as the server resolved it,
  and `X-Forwarded-Proto` the link's scheme. Other forwarding and client-IP
  headers (`Forwarded`, `Via`, `X-Real-Ip`, `Proxy-Client-Ip` and the like),
  URL and host overrides (`X-Original-Url`, `X-Host`, ...), and header names
  with an underscore, are removed. redrop's own cookies are never sent to the
  app, and a `Domain` on the app's cookies is removed, as is a
  `Clear-Site-Data` from the app. `1xx` responses from the app (such as
  `103 Early Hints`) and response trailers are not passed on.
- **Limits** (see the [operations settings](OPERATIONS.md#configure)): 3 connected and 20 kept tunnels per
  user, 32 open requests per tunnel, 100 MB requests, 1 GB responses, 2 GB per
  user per hour over all their tunnels, and about 90 seconds for the app to
  start answering. A visitor who stops reading is cut after the idle
  timeout. A request stuck behind an app that hasn't read its upload is
  reset on its own after the idle timeout; the tunnel stays connected.

The server keeps connected tunnels in memory: run one redrop process. See
[`docs/DESIGN.md`](DESIGN.md#tunnels) for the protocol and threat model.

### Agent skill

```sh
redrop skill install                  # ~/.agents/skills/redrop, linked from ~/.claude/skills/redrop
redrop skill install --scope project  # ./.agents/skills/redrop, linked from ./.claude/skills/redrop
redrop skill status                   # where it is, which CLI installed it, current or not
redrop skill update                   # refresh managed installs (self-update does this too)
redrop skill uninstall --yes
redrop skill show                     # print SKILL.md without installing
```

The CLI carries an [Agent Skills](https://agentskills.io/) directory that
teaches coding agents to publish with redrop: `SKILL.md`, a document
template, and `references/cli-guide.md`, generated from this binary's
`redrop guide`. The source lives in `internal/agentskill/skill/` and is
embedded at build time, so the installed skill always matches the CLI.

The files exist once, in the cross-agent `.agents/skills/redrop`. Claude
Code reads only `.claude/skills`, so when `~/.claude` (or
`$CLAUDE_CONFIG_DIR`, or `./.claude` for a project) exists, install links
`.claude/skills/redrop` to `../../.agents/skills/redrop`, or to the absolute
path when a relative link would not resolve. `--no-claude-link` skips the
link. On Windows, or when a symlink can't be made, install prints the
command to create the link by hand instead of copying the files again.
`--dir PATH` installs into exactly `PATH`, with no link.

An install is managed: `.redrop-skill.json` records the CLI version and a
SHA-256 for each file. Install and update replace only managed, unmodified
content and write through a temporary directory that is renamed into
place. A directory redrop did not install, a symlink (such as one into a
dotfiles checkout), local edits, or a `.claude/skills/redrop` that is not
redrop's link make install exit 2 without writing anything. `--force`
moves a directory aside to `PATH.bak-<UTC time>` and replaces a symlink
without touching its target. Delete the backup after checking it: an agent
may load it as a second `redrop` skill. `uninstall` removes redrop's link
and only the files that still match the manifest.

`redrop self-update` refreshes managed installs with the new binary, and
`redrop whoami` prints a hint on stderr when an install is older than the
CLI. None of the skill commands contacts the server.
