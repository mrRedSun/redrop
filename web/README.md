# redrop dashboard

The React dashboard is embedded in the Go server. It is not a separately hosted application.

## Develop

Use Node 24 and the repository's Go toolchain:

```sh
npm ci
npm run dev
```

Vite proxies `/api` to `http://127.0.0.1:8080`. Set `REDROP_DEV_API` to use another development backend. First-run setup requires the one-time link emitted by the server; registration is otherwise invite-only.

From the repository root, `./scripts/dev-server.sh` builds both the dashboard and Go binaries and restarts the LAN-only development service. It requires systemd and is not a production deployment command.

## Verify

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run test:browser   # Playwright gates; see docs/ARCHITECTURE.md
```

`npm test` runs the generators' tests (design tokens, preview policy, invisible characters) and then `scripts/run.mjs test`, Node's test runner over the dashboard (Schema, API failure, form-mapping, redirect, redaction and atom tests), the share frontend (page decoders, viewer, panel, feedback, live reload, media player, code browser, Markdown and highlighting) security-core (crypto, keys, fragments, intake, viewer and worker), and the web upload (tar writer against `internal/sharing/testdata/web-bundle.tar.gz`, skip and entry rules, folder listing, and the engine's chunking, resume, retry and cancel against a fake server; `UPDATE_WEB_BUNDLE_FIXTURE=1 npm test` rewrites the fixture after a deliberate layout change). It does not require a running server.

`npm run lint` runs Oxlint, rejects invisible format characters (Unicode Cf, Zl, Zp) in `packages/*`, `apps/share/`, `apps/marketing/`, and `scripts/` (write them as `\u` escapes), and checks the share and marketing stylesheets' Prettier formatting (`npm run format:css` fixes it). Every workspace under `packages/*` and `apps/*` also defines `typecheck` and `test` scripts (`npm run typecheck -w @redrop/<pkg>`, `npm test -w @redrop/<pkg>`) and a local `README.md` contract. `npm run check:generated` checks that the generated files match their sources (CI runs it; `npm run build` does not, because the image's web stage has only `web/`):

| Source | Generator | Outputs |
| --- | --- | --- |
| `packages/design/specs/tokens.json` | `npm run gen:tokens` | `packages/design/src/tokens.css`, `packages/design/src/email-tokens.ts`, `packages/security-core/src/page-tokens.gen.ts`, `packages/design/src/theme.gen.css` |
| `packages/design/specs/preview-policy.json` | `npm run gen:policy` | `packages/design/src/preview-policy.gen.ts`, `../internal/sharing/preview_policy_gen.go` |
| `packages/design/specs/share-contract.json`, `packages/design/specs/icons.json` | `npm run gen:contract` | `packages/design/src/contract.gen.ts`, `packages/design/src/icons.gen.ts`, `../internal/webcontract/*_gen.go` |
| `packages/design/specs/file-types.json` | `npm run gen:file-types` | `packages/design/src/file-types.gen.ts`, `../internal/webcontract/file_types_gen.go` |
| `packages/design/specs/review-limits.json` | `npm run gen:review-limits` | `packages/design/src/review-limits.gen.ts`, `../internal/review/limits_gen.go`; also checks `../internal/review/guide.schema.json` against every limit that names schema pointers |

`packages/design/specs/byte-format.json` is not generated: it holds the golden cases that `formatBytes` (`packages/artifact-views/src/format.ts`) and the server's `internal/humanize` both must pass (decimal units, one decimal below 100 and none from 100 up, a count that rounds to 1000 shown in the next unit).

`npm run test:browser` and the end-to-end scripts (`../scripts/e2e.sh`, `../scripts/e2e-upgrade.sh`) drive Playwright or Chromium through `scripts/browser-harness.mjs`. Set `CHROMIUM` to a Chromium executable (it runs with its sandbox on) to use it instead of Playwright's pinned build.

For the live Schema contract check, use disposable development state initialized by `scripts/e2e.sh`:

```sh
BASE=http://127.0.0.1:8080 npm run check:contract
```

This check creates/revokes a token and an invite, round-trips artifact settings, and logs in/out. Do not point it at production. `E2E_USER` and `E2E_PASSWORD` override the development fixture credentials. Do not put real credentials in source files or command history.

## Styles and themes

Three surfaces use Tailwind: the dashboard (`apps/dashboard/src/index.css`), the review guide page (`packages/review/styles/review.css`) and the landing page (`apps/marketing/src/marketing.css`). All three import `@redrop/ui/tailwind-base.css` right after `@import "tailwindcss"`: `tw-animate-css`, the generated tokens (`@redrop/design/tokens.css`, `@redrop/design/theme.gen.css`), one `dark` variant (it matches `.dark`, `[data-theme="dark"]`, and a dark system when the page has not picked light, so it works for next-themes' class and the share pages' attribute alike) and the `@theme inline` mapping from tokens to utilities.

The review and landing stylesheets scan only the files they list (`@source`). `npm run build` fails when the landing page bundles a `.tsx` component that `apps/marketing/src/marketing.css` does not list (`assertMarketingSources` in `scripts/share-graph.ts`), because Tailwind would otherwise drop that component's utility classes without any error. Add the file to the `@source` lines.

Bundle budgets, all gzip: `npm run check:dashboard` holds the dashboard's main chunk (the script `index.html` starts) to 250 KiB; `npm run check:share` holds the review page to 156 KiB startup JS and the landing page to 12 KiB startup plus 162 KiB lazy. The React pages' shared libraries are the named chunks `react-vendor` and `ui-vendor` in the report.

### Theme persistence policy

Each surface keeps its theme choice differently, on purpose; do not unify them:

| Surface | Mechanism | Persisted? |
| --- | --- | --- |
| Dashboard | next-themes: `class="dark"` or `class="light"` on `<html>`, system by default | Yes, in this browser's `localStorage` (the dashboard origin only) |
| Review guide page | `data-theme` on `<html>` (`packages/review/src/theme/theme.ts`), system by default | Yes, as `redrop.review.theme` in the artifact origin's `localStorage`, when storage works |
| Landing page and every other share page (card, gate, viewer, file, code browser) | `data-theme` on `<html>` (`apps/share/src/theme.ts`), system by default | No: an origin-local, per-page choice held only in the DOM, which a reload resets (`apps/share/src/theme.ts`) |

The generated tokens follow `prefers-color-scheme` unless a page sets `.light` or `data-theme="light"`, so a page with no choice made is always right on first paint.

## Review guide page

`packages/review/` (`@redrop/review`) is the review guide page (docs/DESIGN.md "Review guides", "The page"): its contract, diff parser, response model, HTTP transport and React UI. The share build compiles `packages/review/src/entry.tsx` as its `review` entry, which the server mounts on a review link under the page's own policy; it reads the shell's data attributes, fetches `guide.json` and `change.diff` from the link, and posts responses to `/__redrop/review/state` and `/__redrop/review/events`. Only chunks that entry alone loads may bundle React and the shadcn/ui primitives (`scripts/share-graph.ts`). The guide and event contract decode with dependency-free decoders (`packages/review/src/contract/decoder.ts`); neither the review page nor the landing page may bundle Effect. The review page, the landing page, and the dashboard serve the Latin subsets of Doc Sans and Doc Mono as woff2 files (`@redrop/ui/fonts.css`, 72 KiB budget on share pages); other text falls back to the system font stacks. No other share page loads a font.

`npm run dev:review` serves the demo with the sample guide in `packages/review/demo/public`; `npm run build:review-demo` builds it into `dist/review-demo` for publishing as a static bundle. The demo keeps responses in the browser and adds the Agent view, simulated failures and a reset; the production entry has none of them. `npm test` runs the unit tests (`scripts/review.test.ts`). The page reuses the shared shadcn/ui primitives and theme (`@redrop/ui/tailwind-base.css`) and the share build's Markdown and highlight workers.

After `npm run build`, `npm run test:browser` includes `TestReviewBrowser`, which runs `scripts/review-server-browser.ts` in Chromium against the real server: desktop and phone flows, a stale second tab, a revoked link, the no-JavaScript fallback and the policy, then the committed events through the owner API. `REVIEW_SHOTS=<dir>` keeps a screenshot of each step.

After `npm run build:review-demo`, run `node scripts/review-browser.ts` with `CHROMIUM` set to a sandboxed Chromium executable. It checks phone layout, draft recovery, keyboard ranges and the finish/retry flow against the built files without contacting a server. Desktop shortcuts: J/K move between stops; in a diff gutter, use Up/Down, hold Shift to extend, Enter to comment and Escape to cancel. Drafts live only in the current tab. The progress meter counts verdicts and answers, not visits.

## API and feature conventions

Use Effect v4, `@effect/platform-browser`'s `BrowserHttpClient.layerFetch`, and `@effect/atom-react`. Feature modules contain:

- `schemas.ts` for wire and form Schemas, defaults, and pure form-to-request mappings.
- `endpoints.ts` for typed calls through the `RedropApi` service.
- `atoms.ts` for reads, writes, invalidation, and notification policy.
- `pages/` and `components/` for UI that only consumes feature atoms.

Forms use React Hook Form and the Standard Schema resolver over Effect Schema. Shared components must not import features. Oxlint checks these boundaries. Full conventions, rationale, and the module map are in [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md).

`npm run gen:api` refreshes `openapi.json` from Go and regenerates `apps/dashboard/src/lib/openapi.gen.ts` (`npm run gen:openapi-schemas`, `scripts/gen-openapi-schemas.ts`, no dependencies): one Effect Schema per OpenAPI component schema. Feature `schemas.ts` files use those Schemas directly, or replace a few fields with `narrow` (`src/api/codecs.ts`) where the dashboard reads more than the document declares: literals for an enum declared as a plain string, `Redacted` for a secret, `null` for a Go pointer. `check:generated` fails when `openapi.gen.ts` is stale. There is no second generated TypeScript client.

## Build

`npm run build` writes the dashboard to `../internal/webui/dist` and the share build to `../internal/content/ui/dist`. Both keep `.gitkeep` and replace their generated assets. Compile the Go server only after building: a server binary from an unbuilt checkout refuses to start because the share manifest is missing. See [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md#development-and-checks) for the share build's boundaries and checks.

TanStack Query, openapi-fetch, zod, and Effect v3 platform packages are not used. Install with `npm ci` so local and release builds use the lockfile.
