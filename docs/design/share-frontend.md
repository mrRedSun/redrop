# Share frontend design

Scope: redrop-owned pages on the content origin, their assets, and their CSP builders. No deployment is included. This page is the design record. [DESIGN.md](../DESIGN.md) ("Share build assets", "Code browser", "Viewer frame", "End-to-end encrypted links") describes what ships, and [ARCHITECTURE.md](../ARCHITECTURE.md) ("Development and checks") describes the build, the checks and the module map. Where this page and those differ, they win; the sections under "Original proposal" are kept as the reasoning, not as a description of the code.

## Status

The programme ships as one branch, `feat/media-player` (draft PR #51), phase by phase. The media player of #51 was migrated into the new structure inside the programme rather than merged first.

| Phase | Subject | State | Last commit |
| --- | --- | --- | --- |
| 1 | Design tokens and shared CSS recipes | shipped | `3352924` |
| 2 | Share build, `internal/content/ui`, Playwright gates | shipped | `f9eadfc` |
| 3 | Typed panel, frame, live, feedback and media modules; `frame` and `file` entries | shipped | `756c2b5` |
| 4 | Shared layouts, per-page stylesheets, strict page CSP, `gate` entry | shipped | `9d9617e` |
| 5 | Plaintext code browser: browse and source routes, `browse` entry, highlight worker | shipped with 6 | `8c45295` |
| 6 | Markdown and README preview, Markdown worker | shipped with 5 | `b959740` |
| 7 | Typed `security-core`, `encrypted` entry, classic security scripts | shipped | `4136ac0` |
| 8 | Encrypted code browsing | done | `5a84898` |

Review follow-ups (code quality rounds on phases 1 to 7 and the code browser) land after these commits: they change no product contract.

## Decisions in force

These hold today. Each came out of building a phase; the proposal below is silent or says otherwise only where noted.

1. **Rendering.** Go `html/template` renders every page, with typed view models and shared partials; small typed TypeScript enhancements are built in `web/`. No React, dashboard router, API client or Effect runtime on artifact pages. Two redrop-owned pages are React apps over a Go shell, each within its own module allowlist (`web/scripts/share-graph.ts`): a review guide's page and the content apex's opt-in landing page (`web/marketing/`, lazy islands on fixtures). Neither loads the router, the atom bindings or the API client, and a chunk both load must pass both allowlists. The artifact is exactly the uploaded bytes (see "Contracts that do not change").
2. **Tokens and CSS.** `web/design/tokens.json` generates the browser CSS variables and the email tokens. Share CSS is built per page kind (`card`, `file`, `viewer`, `browse`) from `web/share/styles/`. No `<style>`, `style` attribute, `'unsafe-inline'`, hash or nonce on any page or policy. No lazy chunk carries CSS, and stylesheets are scanned for remote, protocol-relative and imported references.
3. **Share build.** Manifest format version 2: seven entries (`page`, `gate`, `frame`, `file`, `encrypted`, `browse`, `encrypted-browse`) and a `workers` map (`highlight`, `markdown`). Go validates it at startup and derives tags and CSP sources from it; files are served only by exact manifest lookup under `/__redrop/assets/`. A missing build fails startup. The three security scripts are classic scripts in `dist/security/`, outside the manifest, at stable URLs.
4. **Gate.** The gate's fragment script is its own entry, run as a classic script right after the form: a module would run after parsing and a quick submit could beat it. The build check keeps it free of module syntax.
5. **Misses.** A miss on an artifact host lists the card stylesheet's exact path on `<scheme>://*.<content domain>`, so every miss is byte-identical on every host. A `/__redrop/` path that no exact route answers is the uniform miss on the apex too. The service-worker ban compares header values case-insensitively.
6. **Key intake.** The app origin serves the card stylesheet's bytes at `/e2e/intake.css`; assets are same-origin only. The intake hides its Open button through a wrapping paragraph that its script reveals.
7. **Encrypted viewer.** The guard is built as its own chunk and is the `encrypted` entry's first import, so no shared chunk evaluates before it (`check-security.mjs` enforces the order). The page carries a "could not be opened" text that the entry removes when it runs. Its profile names the version space for `connect-src` and exactly the worker's registration URL for `worker-src`.
8. **Code browser.** Routes `/__redrop/browse/` and `/__redrop/source/`; folder expansion is the browse route's JSON form (`?redrop-format=tree`), gated like the page and never counting. `worker-src` lists each worker and its static imports, because browsers fetch a module worker's static graph under the page's policy; the worker's own response policy lists every chunk it may import. `connect-src` names the two route prefixes (plus feedback when enabled). A worker is started per job and terminated when the job ends. READMEs: exactly `README.md`, else the bytewise-first case-insensitive `readme.md`, else `README.txt`. The panel, with feedback filed against the artifact path, appears on browse pages. A single text file's page also links "Browse files" when allowed; media, PDF and other binary pages do not.
9. **Who may browse.** Names are browsable by default only where they are already listed: a single file, or a bundle whose `/` is a directory listing. A site (a bundle with an entry page) needs the owner's "Allow browsing files" (`browse_files`). See "Code browsing contract".
10. **Markdown.** JS-enhanced rendering over escaped source; rendered HTML is bounded by the source's length (`markdownHtmlPerSource`, `markdownHtmlSlack`), in the worker and again in the page. The CLI renderer drops a rejected image with its alt text, where the preview keeps the alt text.
11. **Cross-language single sources.** The share-preview limits (`web/design/preview-policy.json`), and the routes, query parameters, entry, worker and security-script names, feedback and quote limits, live reconnect delay and icon registry (`web/design/share-contract.json`, `web/design/icons.json`) are each written once and generated for Go and TypeScript. File labels, icons, Markdown eligibility and default prose wrapping come from `web/design/file-types.json`, generated for Go and TypeScript; both plaintext and encrypted browsers use them. `web/design/*.json` changes are made there, never in a generated file.
12. **Where code lives.** `internal/content` owns routes and every URL it emits (view URLs are built there from `internal/sharing`'s path rules); `internal/sharing` supplies content facts and bounded reads and knows no route. Handlers build page data and `pages` render it.
13. **Browser gates** run with `npm run test:browser` after `npm run build`; the Go tests that drive a browser run only with `REDROP_BROWSER_TESTS=1`, which that script sets. `scripts/e2e-upgrade.sh` checks upgrade and rollback against a worker registered by an earlier release.

## Encrypted code browsing

Phase 8 adds the encrypted code browser described in DESIGN.md "Encrypted
code browser": one page, `/__redrop/browse/?redrop-e2e=1`, with every path
in the fragment, the `encrypted-browse` entry (guard chunk first), and two
security-core modules: `snapshot.ts`, which holds the key and releases only
authenticated bytes fetched by opaque object name, and `browser.ts`, the
bootstrap. The viewer's address refusals moved to `admit.ts` so both pages
refuse the same addresses. The UI side (`web/share/e2e-browse/`) builds
browse.html's markup in the page and mounts the plaintext browse, code and
Markdown modules over a local adapter that answers their typed endpoints
from the snapshot. Choices made, each the safest reading of this document:

- Gating: the owner's rule needs the manifest's start page, which only the
  page can read, so the page applies it (`e2e-browse/rule.ts`), and
  `browse_files` is now accepted for encrypted artifacts as a server-visible
  flag. It reveals no name; the rule is presentation, not secrecy, since a
  key holder can decrypt the manifest anyway.
- The browse page takes only a key stored by an earlier visit of the full
  link; the intake keeps opening the viewer. Its guard is armed before the
  key is read.
- Every view after the first re-authenticates the manifest through the
  gates, so in-page navigation stops when access ends, like plaintext page
  loads.
- No info panel or feedback on the encrypted browser (feedback would carry
  a plaintext path), and rendered Markdown shows no images (their requests
  would carry paths); local Markdown links become fragment routes.
- Address changes use the guard's `replace`, so in-page navigation adds no
  history entries: Back leaves the page rather than walking its views.
- Type labels and icons match plaintext listings through the generated
  `file-types.json` contract; sizes remain exact byte counts.

## Original proposal

Everything below is the proposal this programme started from, with a few lines corrected where shipped behaviour contradicts it (marked "Shipped:"). All eight phases exist as described above; this proposal keeps the reasoning and original acceptance criteria.

## Decision

Keep Go `html/template` rendering and add small, typed TypeScript enhancements built in `web/`. Share design tokens, CSS recipes, icons, and pure utilities with the dashboard and emails. Do not load React, the dashboard router, its authenticated API client, or its Effect runtime into artifact pages. (Later, the review guide page and the apex landing page became the two React exceptions, under item 1's allowlists.)

Make code browsing a first-class, explicit view of uploaded files, not a rewrite of those files. Ship the plaintext browser first. Keep encrypted viewing on its existing assets until a separate security-reviewed migration.

### Grounding

This table is the starting point, not today's code: every row's consequence was acted on in the phases above. Read against `origin/main` at `d266df2` and `feat/media-player` at `eb543c5`, the branch for draft PR #51.

| Existing implementation | Consequence |
| --- | --- |
| `internal/content/pages.go`, `templates/file.html`, `sharing.TextPreview` | Text preview is an escaped `pre`, limited to 1 MiB. Empty text is indistinguishable from no preview in the template. |
| `templates/layout.html`, `templates/style.css`, `static/viewer.css` | Shared head/footer already exist, but document and panel palettes differ. CSS is hand-minified. |
| `static/viewer.js` | 714 lines on main, 1,108 with #51. Panel, frame navigation, feedback, live reload, e2e bootstrap, and media share one IIFE. |
| `web/`, `internal/webui`, `web/emails` | A locked TS/Vite build, oxlint, Node tests, and React Email generation already exist. Email colors are copied literals. |
| `pages.go`, `viewer.go`, `e2e.go`, `intake.go` | Viewer scripts are path-pinned. Gates are an exception to the no-inline-script rule: one hash-pinned fragment-preserving script. Generic pages allow inline styles; intake styles are hash-pinned. |

The governing contract is [DESIGN.md](../DESIGN.md), especially Principles, Viewer frame, Live reload, Viewer feedback, End-to-end encrypted links, and Markdown documents. [ARCHITECTURE.md](../ARCHITECTURE.md) defines service ownership. No glossary or `docs/adr/` convention exists on this base; this document records the decision instead of introducing a second decision log.

### Options considered

| Strategy | Benefits | Cost and decision |
| --- | --- | --- |
| Go rendering plus typed DOM enhancements | Useful without JS, small entry, preserves native forms/media/popovers, fits current frame model | React components cannot render directly in Go. Recommended: share their design inputs and tests, not their runtime. |
| React share app built beside the dashboard | Direct shadcn component reuse, familiar state and test tooling | Client-only rendering loses the useful no-JS page. Hydration needs a second renderer or duplicated Go markup; dashboard providers add weight and authority the content origin does not need. Rejected. |
| Go shell plus React or Preact islands | Can isolate a future complex notebook/table widget | Two DOM owners and hydration contracts complicate the current panel and media controls. Preact adds another runtime and component compatibility testing. Defer islands until a measured interaction warrants one. |

A smaller runtime is not a security boundary. The artifact frame can already read and change its same-origin parent. The panel remains a convenience, never an authenticity or security indicator.

## Contracts that do not change

These are hard rules for every phase and still in force.

1. An artifact is exactly the uploaded bytes. Do not inject scripts, patch its history, attach new artifact-DOM listeners, or rewrite links. Code and Markdown previews live only in redrop-owned documents. Raw files and downloads remain byte-for-byte identical.
2. Retain per-artifact origins under `usercontent.example`, separate from the app at `redrop.example.com`. No new domain, cross-origin credential bridge, parent-domain cookie, or content-origin dashboard session. Keep host-only grants, HttpOnly access cookies, no CORS, and existing owner-preview cookie behaviour. Theme storage is origin-local, not cross-domain synchronization.
3. Preserve `sharing.modeFor`, Fetch Metadata dispatch, direct views, `Vary: Sec-Fetch-Dest`, version authorization, uniform misses, and one-view-per-visit rules. Viewer subresources and preview fetches never count views. A JS-disabled plain HTML frame still loads its artifact; frame address following and live reload require JS as today.
4. Preserve the same-origin, unsandboxed artifact frame, its fullscreen/clipboard permissions, dashboard preview, and service-worker ban. Only the gated e2e worker may serve its existing `/__redrop/v/` scope. Do not grant the new code highlighter service-worker privileges.
5. E2e key text stays on the app-origin intake. Keep non-extractable key handoff, IndexedDB expiry, key-attempt rejection, pre-frame navigation guard, authenticated decryption, and fail-closed behaviour. No-JS encrypted pages explain that JS is required; they never expose ciphertext as a successful preview.

Live reload remains limited to the existing current-version, framed plaintext modes. File pages and the new code browser do not acquire a reload stream. Feedback stays opt-in, owner-readable only, origin-checked, and plaintext even for e2e content. The code browser must map its reserved URL back to the artifact page path before posting feedback.

## Presentation and build ownership

### One token source

Introduce `web/design/tokens.json`, validated by a checked-in generator with no network access. Store semantic light/dark colors, syntax roles, system sans/mono stacks, type sizes/line heights, radii, spacing, focus rings, and control sizes. Keep the dashboard's neutral palette as the starting point. Give links and focus a named semantic color instead of preserving the panel's accidental second palette.

Generate browser CSS custom properties and a typed email token module. Express each color once in a deliberate sRGB representation, including alpha where needed; CSS and email hex/RGBA output derive from it. Do not maintain separate hand-edited OKLCH and hex tables. Contrast tests composite transparent colors against their actual background.

| Consumer | Adapter |
| --- | --- |
| Dashboard | Existing Tailwind/shadcn variable names map to generated variables. Keep `.dark` selection and the dashboard's theme provider. |
| Share pages | Namespaced `rd-*` CSS recipes use the same variables. Default to system theme via CSS, with optional explicit light/dark preference only on redrop-owned pages. No JS is needed for system dark mode. |
| Emails | React Email uses generated literal colors and pixel dimensions at generation time. Base inline styles use the light tokens; supported dark-mode CSS uses the dark tokens. Clients that strip it retain a readable light email. No dependency on CSS variables, remote fonts, or dashboard JS. |

Shared UI inputs live in `web/shared/ui/`: scoped CSS recipes, a small static icon-path registry, and plain data helpers. Start with buttons, fields, focus treatment, metadata rows, copy status, and file-type labels. React wrappers and Go partials implement their own semantic markup over those recipes. Email layout stays email-specific. Sharing an interactive Radix popover with a Go native popover would create more machinery than it removes.

Share-page-only rules live under `web/share/styles/` (shipped: `card.css`, `panel.css`, `frame.css`, `media.css` and `browse.css`, composed into one stylesheet per page kind by `styles/pages/`); only cross-consumer recipes remain in
`web/shared/ui/recipes.css`. Token validation derives names from the data,
checks theme role parity, and keeps contrast pairings as code policy. Usage
tests reject undefined `var(--rd-*)` references across CSS, dashboard sources,
Go templates and email components. The drift gate checks both generated Go
stylesheets and preserves their generated-file headers. Reserve `--rd-*` for
generated design tokens; the player's runtime height and progress use
`--viewer-*`, not the design-token namespace.

Readable source CSS replaces hand-minification. The build minifies output. Do not apply the dashboard Tailwind reset to share pages or artifact frames. No styles enter an artifact document. Migrating the portable CLI Markdown document to these tokens is a separate choice, not a dependency of this plan.

### Typed modules

Proposed source layout, with narrow imports enforced by oxlint and an import-graph check. Shipped: the `entries/` directory also holds `page.ts` and `gate.ts`, the preview modules and the code browser sit in `code/`, `browse/` and `markdown/`, and ARCHITECTURE.md holds the current module map.

```text
web/share/
  styles/           page.css, viewer.css; share-only document and panel rules
  entries/          frame.ts, file.ts, browse.ts, encrypted.ts
  page-data.ts      validate escaped data attributes and viewer-safe DTOs
  panel/            times, countdown, native-popover fallback
  frame/            read-only location following, version URL mapping
  live/             EventSource lifecycle and coalesced frame reload
  feedback/         selection adapter, bounded request/response codecs
  media/            #51 controls, sizing, shortcuts, lifecycle cleanup
  code/             source lines, anchors, copy, wrap, language selection
  browse/           breadcrumbs, paged directory/tree enhancement
  markdown/         parser, sanitizer policy, heading/link mapping
  transport/        only reserved content-origin endpoints
  security-core/    crypto, key store, intake/helper, guard, e2e worker
web/shared/         tokens, icon data, pure formatting, CSS recipes
```

Each enhancement owns one redrop DOM subtree and returns a disposer. Cleanup cancels fetches, workers, observers, timers, and listeners. Pure parsers and reducers accept clocks/transports as arguments for deterministic tests. Page data is untrusted even when Go emitted it: decode versions, flags, paths, and bounded strings at the entry. Never embed executable JSON or interpolate source into scripts.

Use strict TS, the existing Node test runner, oxlint, and the existing lockfile. Content transport owns `fetch` and explicit timeout/error handling, with runtime codecs for its small contracts. It must not import the dashboard's `/api/v1` client, session watcher, stores, router, or notification service. Effect is not prohibited in shared pure code, but neither its runtime nor schema package should enter the share bundle merely to validate a few attributes. Import tests exercise forbidden dependencies, not just a configuration snapshot.

`security-core` has no UI-framework, Markdown, highlighting, media, analytics, or dashboard imports. Its bootstrap must capture browser functions and install the first capturing navigation listener synchronously before any artifact can run. Never delay the guard behind a lazy import. UI receives a narrow session interface, not raw key material. This is a review boundary, not secrecy from same-origin artifact scripts: retain the documented ability of those scripts to use derived keys.

### Go templates, embedding, and CSP

Keep Go responsible for gates, metadata privacy, page-kind selection, authorization, version selection, initial escaped source/listings, and response headers. `internal/sharing` supplies content facts and bounded reads; it does not know highlighting or frontend builds.

Refactor templates into head, document start/end, brand footer, notice/version bar, panel, file actions, breadcrumbs, directory rows, and code-line partials. Use typed page view models instead of new `map[string]any` payloads. Separate the closing `main` from the existing footer partial. Frame and card layouts must not inherit each other's global layout rules. Retain server-rendered UTC/absolute times and readable status messages without JS. Provide a `details` fallback if native popovers are unavailable.

Add a separate Vite share build config under `web/`, using explicit entries and relative chunk imports. Emit to `internal/content/ui/dist/`, embed through a small content-assets package, and retain the dashboard's separate `internal/webui/dist`. Use one npm install and lockfile, but separate dependency graphs. Do not serve the dashboard dist on content hosts.

The build emits a manifest containing entry dependencies, CSS, and dedicated worker filenames. Go validates it at initialization and derives page asset tags and CSP allowlists from the same manifest. Fingerprinted JS/CSS is served only by exact manifest lookup below `/__redrop/assets/`; no disk traversal, artifact lookup, fallback, or redirect. Missing production assets fail startup clearly. Generated dist is ignored except for an embed placeholder; distributable Go builds require `npm run build` first, as the dashboard already does. Unit fixtures must explicitly supply a valid test manifest.

Keep legacy e2e filenames and responses during the plaintext migration. They are not aliases redirecting into new chunks. The e2e worker's stable registration URL, gate check, scope, and no-cache behaviour survive the eventual rebuild. Shipped: phase 7 retired the legacy `e2e.js` and `viewer.js`; the worker, intake and helper are now built from `security-core` and served at their unchanged URLs.

CSP profiles are explicit: neutral page, gate, file/media, code browser, plain frame, encrypted frame, intake/helper, and worker. Start at `default-src 'none'`; add only each profile's exact manifest script and stylesheet URLs and required endpoints. Enumerate lazy chunks too. Do not broaden to `script-src 'self'`, a prefix wildcard, `unsafe-inline`, `unsafe-eval`, `strict-dynamic`, CDN hosts, or `blob:` workers. Module script requests and worker imports must pass actual browser CSP tests, not just a string assertion.

Externalize the gate's hash-pinned fragment script into a tiny exact-path asset only in the CSP phase, with form-fragment regression coverage (shipped in phase 4 as the `gate` entry). Move inline page CSS to generated external CSS and remove `style-src 'unsafe-inline'`. The #51 player currently writes numeric CSSOM properties for sizing/progress; test this under the tightened policy and move to native progress/SVG attributes if required. Do not weaken CSP to accommodate a styling helper.

Retain profile-specific `frame-src`, `frame-ancestors`, `form-action`, `base-uri`, Permissions Policy, referrer, robots, cache, and MIME protections. Feedback and live endpoints enter `connect-src` only when enabled. The code profile alone permits its exact dedicated highlighter worker URL through `worker-src`; its worker response gets an explicit restrictive CSP and manifest-listed grammar script imports, with no arbitrary network connections. This worker is not the decrypting service worker.

## Code browsing contract

### URLs and folder navigation

Keep the default file artifact page at `/`. Add an explicit `Browse files` link on eligible bundle viewers and listings. Use `/__redrop/browse/<escaped-path>` for redrop-owned directory/code views, with `redrop-version=N` for an authorized retained version. A trailing slash means a directory. Build every segment using one path helper and `selfRef`; never concatenate an untrusted URL or accept network-path, dot-segment, encoded slash/backslash, or reserved-prefix escapes. Browser routes resolve stored files directly, never the bundle entry or SPA fallback.

Do not turn `/app.ts`, `/README.md`, or a bundle's `/` into a code page. Frames, subresources, raw API clients, HTML entry points, and CLI-generated Markdown continue to get the uploaded response. Directory listings without an entry may use the new shared listing layout, but their file links still identify raw versus browser destinations explicitly.

File names in an artifact that already lists them are not secret; a site's unlinked files are. The code browser shows every stored name, so it is open by default only for a snapshot that is a single file (`html` or `file`) or a bundle whose `/` is already a directory listing (no entry, or an entry that is not stored), the exact rule `ResolvePath` uses for `/`. A bundle with an entry page stays closed, so its source maps, config backups and `.env` files remain undiscoverable, unless its owner turns on the per-artifact setting "Allow browsing files" (`browse_files` in the database and API, `--browse-files` on `redrop share`, `update` and `set`, a switch in the dashboard's artifact settings; off by default and for every existing artifact). The setting is read per request for the snapshot shown, so toggling it takes effect at once for every version. A closed snapshot answers browse pages, README previews, tree JSON and the source endpoint with the uniform miss, and no viewer panel or listing links "Browse files". Encrypted artifacts use the same setting with a browser-only manifest rule (DESIGN.md "Encrypted code browser"); tunnels refuse it.

The browser route is dispatched after the same artifact access decision as content. Add it deliberately to reserved routing, not the public asset path. Unknown, unavailable, unauthorized-version, and malformed routes retain uniform misses. A top-level browser visit uses the existing counting rule; tree/source fetches do not count or record gate impressions. Document gate redirects preserve the browser destination and line fragment.

Desktop layout has a collapsible folder navigation column and a file document. Mobile uses a `Files` disclosure above the document. Render breadcrumbs, parent link, directories-first rows, size/type text, and an explicit active file. Icons are local decorative SVGs beside textual labels, not the only indication of file type. Use nested lists and native disclosures rather than an ARIA tree unless the full tree keyboard model is implemented.

SSR emits only immediate children, at most 200 rows per page, with ordinary next-page links. Typed requests expand directories on demand using the same authorization and version policy; do not download a complete tree on first load. New sharing queries must propagate storage errors rather than inheriting `ListDir`'s empty-on-error behaviour. Selection and navigation survive reloads as real URLs.

Below a directory listing show a bounded README preview. Prefer exact `README.md`, then a deterministic case-insensitive `.md` match, then `README.txt`. Do not fetch sibling directories or remote resources. Raw/source links remain available. The no-JS fallback is escaped README source, not a blank loading card.

### Source, lines, and large files

| Operation | Initial policy, to be enforced and benchmarked |
| --- | --- |
| SSR preview | Up to 128 KiB and 2,000 logical lines. Empty UTF-8 files render an explicit empty state. Cut on valid UTF-8 boundaries and show partial-line/truncation labels. |
| Enhanced preview | User-triggered streaming up to 8 MiB or 20,000 lines, whichever comes first. Append at most 2,000 lines per action. Cancel the stream on navigation, cap, or timeout. Beyond the cap offer raw/download, never a silent partial copy. |
| Highlighting | Files up to 256 KiB, individual lines at most 16 KiB, at most 100,000 token spans, and a 200 ms worker execution deadline after readiness. Exceeding a bound leaves escaped plain source. No whole-file highlighting for larger inputs. |
| Rendered Markdown | Up to 512 KiB and a bounded 50,000-node output, and HTML of at most 8 characters per source character plus 64 Ki characters (token counts ignore attribute length, so one long reference URL repeated would otherwise amplify a small source). Over the limit keep source. Bound parsing and token-policy checks in a cancellable worker with a 500 ms job deadline after readiness. Final DOM sanitization runs before insertion and must meet the main-thread budget. |
| Directory work | At most 200 entries per response; no recursive first-load query. Bound open enhancement requests to two per tab. |

These are proposed preview limits, not upload limits. Declare and validate them in one documented share-preview policy. The first implementation can keep them fixed; do not add operator tuning without a demonstrated need. Tests pin all thresholds and UTF-8/newline boundary behaviour.

Preserve the original source buffer for copying; line-number decorations never become copied text. Normalize only the display's line splitting, treating CRLF as one newline. Copy file means the complete original decoded text only when fully loaded within the cap. Otherwise label the action `Copy loaded text` or offer Download. Copy line/range excludes line numbers and preserves source content. The clipboard is user-initiated, reports success only after success, and falls back to a selectable text field. Do not load the whole file merely because the toolbar mounts.

Use a dedicated gated, non-counting `/__redrop/source/<escaped-path>?redrop-version=N` response to stream text without executing it or changing the original MIME response. Fix the displayed snapshot number and ETag at render time. Fetch with an exact-match precondition; reject changed/unavailable snapshots rather than appending bytes from another version. Every request repeats access and version checks. If an initially current version becomes old while older-version viewing is off, further reads stop; an ETag is not an access grant. The endpoint uses `text/plain; charset=utf-8`, `nosniff`, private revalidation, no CORS, and bounded reads/cancellation. An admitted transfer has the same revocation timing as existing file streaming, not a new per-byte authorization promise.

Streaming decoding preserves split multibyte sequences and a final unterminated line. For invalid UTF-8 or binary/NUL data, show a binary/download state instead of pretending replacement characters are the original. Unknown encodings are download-only initially. No unbounded line-index cache, server-side lexer, or in-browser editor is needed. A deep link beyond the preview cap explains the limit; it never points at the wrong line. Later indexed large-file paging requires its own resource-budget design.

### Highlighting and language selection

Recommend a pinned `highlight.js` core with a small allowlist of lazy grammar modules, running in the dedicated module worker. Start with plain text, Go, JS/TS, HTML/XML, CSS, JSON, shell, Python, YAML, Markdown, and diff syntax coloring. Language comes from a shared filename/extension table, then an explicit user override. Accept safe known fence aliases. Unknown means plain text; do not run heuristic language detection across grammars or load a grammar named by a URL in the artifact.

The worker returns bounded text spans with enumerated syntax roles. The UI verifies that their concatenated text equals the original input and creates text nodes and allowlisted spans. Never assign a highlighter's HTML directly to `innerHTML`. Timeout, crash, unsupported language, and CSP refusal all retain usable source. Terminate the worker on timeout; a synchronous lexer on the main thread cannot honor a timeout.

Chroma is already used by the CLI Markdown renderer, but adding it to content serving moves regex parsing and rendering work onto the shared server, offers no e2e solution, and creates a second execution path. Reject server-side highlighting for this phase. Shiki with its JS engine is a viable later alternative for richer grammars; WASM/Oniguruma and a large theme/language payload are not worth a CSP or size expansion here. No CDN highlighting.

### Permalinks and accessibility

Render real `id="L10"` anchors for source lines. `#L10` and `#L10-L20` select one line or an inclusive range. Click and Shift-click update the range; keyboard actions offer the same operation. Parse only positive safe integers within the file, normalize reversed ranges, cap selected ranges at 2,000 lines, and give invalid anchors a visible explanation. A no-JS `#L10` anchor scrolls to that line. Range fragments require JS because the server never receives the fragment; without it the source remains readable but the range does not scroll or highlight. JS adds range highlighting and copy-link actions.

Default links refer to the current view and may change as versions change. Offer a version-pinned permalink only while older-version viewing is allowed, explain its revocability, and keep version selection in the URL. Never imply that disabling older versions leaves a permanent public link.

Keep line numbers out of copied/selected source and repetitive screen-reader text. Use real buttons/anchors, `aria-pressed` for wrap/source toggles, visible focus, a labelled scroll region, and a restrained live status for copy/errors. Wrap defaults off for code and on for prose; persist only that harmless preference with storage failures handled. Do not place a tab stop on every code token. Preserve browser find, text selection, print, 200% zoom, reduced motion, and forced colors. Show bidi/control-character warnings without silently altering copied source. At 320 px the document has no horizontal page overflow; unwrapped code scrolls within its own region.

### Markdown is a preview, not a new publication

CLI conversion remains in `internal/markdown` before upload. Its self-contained output and pinned renderer are unchanged. The new browser renderer covers raw `.md` file artifacts and README/source files inside bundles, including direct API uploads. It never replaces a stored file or rewrites a previously CLI-rendered document.

Recommend pinned `markdown-it` with raw HTML disabled and a sanitizer such as DOMPurify before insertion. Validate worker-produced output again at the DOM insertion boundary. Share a language-neutral malicious-input corpus and policy expectations with the Go renderer, not Go's HTML output or a second server renderer. Parsing alone is not sanitization.

Allow basic GFM text, tables, lists, headings, and fenced code. Reject scripts, raw HTML execution, event attributes, arbitrary styles, forms, embeds, SVG/MathML, `base`, and DOM-clobbering names. Namespace generated heading IDs and map authored heading links. Permit only deliberate HTTP/HTTPS/mailto anchor navigation with `noopener noreferrer nofollow`; block active/data/blob schemes and strip tracking-capable external images. Local images must resolve to an existing file within the same artifact snapshot and cannot escape into `/__redrop/` endpoints. Resolve links relative to the Markdown file's directory, preserve the selected version, and reject root escape and malformed encodings. Never fetch a URL to inspect or embed it.

Rendered/source controls are real links with a query choice and progressive enhancement. SSR always includes bounded escaped source; JS may replace it with sanitized rendering and remembers the explicit URL choice. Source remains available if the parser, sanitizer, or lazy chunk fails. No executable diagrams, raw notebook HTML, plugins that fetch resources, or automatic external previews.

## Performance and verification gates

Budgets below are targets for acceptance, not measurements of this design:

| Budget | Gate |
| --- | --- |
| Plain page startup | At most 35 KiB gzip JS and 20 KiB gzip CSS, excluding preview text; gate/message pages load no viewer code. Media adds at most 20 KiB gzip on media pages only. |
| Optional code/Markdown | Highlight worker/core at most 100 KiB gzip plus 30 KiB per selected grammar; Markdown parser/sanitizer at most 120 KiB gzip. Neither loads on ordinary HTML viewers. |
| Interaction | In a pinned browser fixture with CPU throttling, no main-thread enhancement task over 50 ms for a 128 KiB/2,000-line sample; highlight failure does not delay first source paint. |
| Memory and work | Additional preview heap at most 64 MiB for the 8 MiB fixture; bounded token/line/node counts and worker deadlines are hard gates. No hidden-tab polling except the existing visible-only frame-follow fallback. |

Keep deterministic limits and gzip/import-graph checks in required CI. Use repeatable benchmark distributions for timing/heap and investigate regressions rather than flaky single wall-clock assertions. Measure real cold loads per artifact origin; content-host caches are not shared across artifacts. No runtime telemetry, source-content logging, third-party resources, or public test artifacts.

Extend `web/scripts/run.mjs` with share unit tests and a separate browser command. Add a pinned Playwright dev dependency for ordinary Chromium/Firefox/WebKit scenarios; keep `scripts/e2e-browser.mjs` and its hostile-artifact probes as an independent e2e gate. Test actual built assets through the Go server on disposable state, not a Vite page with relaxed CSP. All CLI calls use an explicit disposable `REDROP_CONFIG`; never restart shared development services or reset production data.

Go tests cover escaped templates, privacy-safe data, reserved routing, traversal, gating, counting, version changes, MIME/cache/security headers, and raw/download byte equality. Browser tests cover no JS, blocked storage, keyboard/touch, light/dark, long names, mobile overflow, clipboard failure, failed chunks, worker timeout, revocation, and CSP violations. Mocks cannot prove browser isolation or CSP.

CI uses `npm ci`, token generation/drift checks, typecheck, lint, unit/browser tests, bundle checks, and dashboard/share builds before Go vet/tests/race checks and dependency scans. Extend the existing Docker Node stage to build both outputs and copy both into the server stage. Verify the embedded manifest in the built container. Keep browser binaries/build tools out of the runtime image. Images build and publish only through GitHub Actions to GHCR after required checks; never manually publish from the host. Pin new actions to full SHAs and packages to deliberate locked versions. Ensure promotion/scanning covers the actual release image digest rather than only an earlier independent rebuild.

## Migration PRs

Dependencies: 1 → 2 → 3 → 4 → 5. The later PRs follow below. Shipped: phases 5 and 6 landed after 4 and 7, merged onto 4's strict profiles, as one change. Each PR updates relevant DESIGN/ARCHITECTURE sections when its behaviour actually ships; this proposal alone does not change the product contract. The maintainer of `internal/content` owns integration and rollback; security-core changes require a dedicated independent security reviewer before merge.

### First delivery

| PR | Acceptance and required tests | Risk and rollback |
| --- | --- | --- |
| 1. Token source and CSS recipes | Dashboard, emails, and existing Go pages consume generated tokens. Remove copied palettes, retain layouts. Generator drift/contrast tests, mail escape/snapshot tests, dashboard/share light-dark and no-JS screenshots. | Theme or email-client regressions. Revert generator adapters and generated files together. No schema changes. Shared intake styling requires header/hash regression tests; no crypto changes. |
| 2. Share build and baseline browser gates | Separate manifest-backed share output embeds beside webui; CI/container builds it. Initially serve a tiny non-security page enhancement. Exact asset lookup, cold-load size, missing-manifest, Docker embed and CSP browser tests pass. | Build and asset-policy errors. Revert the adapter/build target together; legacy viewer/e2e assets remain. **Dedicated security review: asset dispatch and CSP manifest construction.** |
| 3. Plaintext module extraction and #51 migration | Move panel, frame following, live, feedback, and player to typed modules without changing contracts. Keep encrypted viewer on legacy assets. Port existing VM tests to typed functions and run both old/new behaviour fixtures, native media fallback, raw byte, live reconnect/counting, feedback quote/version, and media browser tests. | Lifecycle/order regressions. Revert plaintext entry selection to legacy assets. **Dedicated security review: frame interactions, feedback transport and capability-specific CSP changes.** |
| 4. Shared Go layouts and strict page CSP | Typed models/partials replace incidental layout duplication; CSS is external; gate fragment helper becomes an exact-path script. Verify gate POST/fragment preservation, one-time visits, privacy, no-JS, popover fallback, media CSSOM behaviour and exact CSP on every page kind. | Gates or style breakage. Roll back templates, assets, and policies as one binary. **Dedicated security review: CSP, gates, intake/helper style handling. No crypto refactor.** |
| 5. Plaintext code browser | Gated browse/source routes, bounded text streaming, line/range links, wrap, copy file/line, lazy highlighting, breadcrumbs/tree and file labels. Existing listings remain usable without JS. Test all limits/encodings, traversal/XSS, stale snapshots, old-version-off, view counting, worker cancellation, CSP and accessibility/browser budgets. | New content access routes and parser exhaustion. Revert route activation and new entry; raw URLs and the previous file page survive. **Dedicated security review: authorization, path handling, source endpoint and worker CSP.** |

### Follow-up delivery

| PR | Acceptance and required tests | Risk and rollback |
| --- | --- | --- |
| 6. Markdown and README preview | Add sanitized rendered/source switching and README below listings. Run a shared malicious-input corpus, independent URL-resolution oracle, DOM-clobber tests, source-copy fidelity, limits/timeouts, selected-version relative links, no-JS and blocked-external-network tests. CLI-rendered uploads stay byte-identical. | New HTML insertion boundary. Revert Markdown entry activation; escaped source remains. **Dedicated security review: sanitizer, links/images and rendering CSP.** |
| 7. Isolated e2e TS migration | Move crypto, intake/helper, guard, worker and encrypted bootstrap in a behaviour-preserving PR. Preserve synchronous guard ordering, stable worker URL/scope, ciphertext gates and key-store format. Go vectors, fragment corpus, worker restart/tamper/large-media tests and the full hostile browser probe must pass against built assets. Add no-JS/fail-closed, storage failure and cross-engine guard tests. No code/Markdown feature lands here. | Highest risk: key exposure or persistent worker mismatch. Roll back a matching binary/assets; test existing registered workers against both versions before merge. Keep protocol/database/key-store compatible. **Dedicated security-core review required.** |
| 8. Encrypted code browsing | After 7, reuse the code/Markdown UI through a local authenticated-manifest/content adapter. Tree, README, source rendering and paths stay in the browser; e2e navigation retains fragment-only paths and the guard. Test that network/logs contain no plaintext paths, filenames, key text or source; test revoked/disabled historical access and tampered objects. | Privacy regression or bypassing authenticated-release rules. Revert encrypted browser activation, retain the existing encrypted frame. **Dedicated security-core review: decrypt adapter, navigation, worker and CSP.** |

For PR 8, copy-line links are navigation hints for recipients who already have the complete encrypted link or stored key, not self-contained decrypting links. Do not synthesize or expose key text on the content origin. Browser-only rendering must honor existing small-object authentication and large-object streaming semantics; no unauthenticated source enters a parser. Encrypted directory browsing is an explicit extension of DESIGN.md's current no-listing limitation, now shipped as phase 8.

Every rollback uses the previous tested image by immutable digest through the existing Docker Compose upgrade/rollback workflow. No migration here needs a database change, blob rewrite, volume deletion, or artifact republishing. Previous code permalinks may stop rendering after rollback; raw downloads remain. Do not add an indefinite dual-frontend feature flag. Keep legacy encrypted assets only through PR 7 and remove them when its rollback/worker compatibility tests pass.

### PR #51

Shipped: the owner chose to migrate #51's player into the new structure inside this programme, with no separate merge first. The original recommendation follows. Recommend landing #51 first after its own required checks and browser verification, then extracting it in PR 3. It is a bounded single-file improvement with native controls, no new libraries, and regression tests. Rebuilding it in React would discard useful work without helping code sharing. Preserve its fit/actual/theater modes, image pan/zoom, keyboard exclusions, metadata, fullscreen/PiP, buffered ranges, and failure messages. Split shortcuts/state/DOM control creation under `media/`, use shared icon data/tokens, and remove native controls only after replacement controls mount successfully.

This is sequencing advice, not approval to merge the draft. If #51 is still unmerged when PR 3 starts, move the tested behaviour directly into the typed media module in that PR rather than requiring a temporary main-branch IIFE expansion. Keep approximate frame stepping and current e2e media/range limitations explicit. Encrypted player parity belongs after PR 7, not in its crypto migration.

## Deferred scope and owner choices

Notebook cells/outputs, CSV tables, structured JSON folding, and side-by-side diff/patch navigation are later independent PRs. Basic JSON/diff syntax coloring is included now. No editor, execution kernel, repository synchronization, or automatic notebook HTML execution is planned.

The recommendation is implementable with the defaults above. Before scheduling delivery, the owner should settle these product choices:

- Accept a separate `Browse files` destination rather than changing existing static-site and raw URLs? Recommended yes; it preserves artifact compatibility.
- Accept JS-enhanced Markdown with escaped source when JS is off? Recommended yes. A no-JS rendered preview needs a separately reviewed server parser and contradicts the current client-only renderer ownership.
- Accept bounded previews with Download beyond 8 MiB/20,000 lines? Recommended yes. Arbitrarily large line addressing requires indexed paging and a separate work budget.
- Is e2e browsing required for the first release? Recommended no; plaintext code sharing can ship before the highest-risk migration.
- Is #51 ready to leave draft? Its maintainer decides after its independent verification, not as a side effect of this design.
