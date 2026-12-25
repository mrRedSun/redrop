# redrop architecture

redrop shares agent-produced HTML, files, and static bundles through expiring links. The Go server embeds the React management dashboard. The Go CLI (through `internal/client`) uses the same JSON API.

`DESIGN.md` remains the product contract. This change does not alter the two-domain isolation model, gates, view counting, account roles, invite-only registration, token permissions, or the rule that administrators see other users' artifact metadata but not content or secret links.

## Usage first

A component submits form values, not an HTTP request:

```tsx
const form = useForm({
  resolver: schemaResolver(ArtifactSettingsForm),
  defaultValues: settingsDefaults(artifact, currentVersion.spa),
})
const onSubmit = useFormSubmit(form, artifacts.saveSettings(artifact.id), {
  toArg: (values) => ({ values, kind: artifact.kind }),
  onSuccess: (saved, values) => form.reset(settingsDefaults(saved, values.spa)),
})
```

A filtered list reads a feature atom. Its component does not know the endpoint, response envelope, or invalidation rules:

```tsx
const filter = filterFromSearch(searchParams)
const result = useKeepPrevious(useAtomValue(artifacts.list(filter)))
```

An admin handler can reach only the administrative service ports. Its return type has no secret link to copy:

```go
func (h adminAPI) listArtifacts(c fuego.ContextNoBody) (api.ArtifactList, error) {
    list, err := h.moderation.List(c.Context(), c.QueryParam("q"), c.QueryParam("status"))
    if err != nil {
        return api.ArtifactList{}, err
    }
    return api.ArtifactList{Items: mapItems(list, adminArtifactDTO)}, nil
}
```

## Backend module map

| Module | Owns |
| --- | --- |
| `internal/app` | Constructs storage, services, and transports; dispatches the app and content hosts (`hostRouter`, through `internal/hostclass`); starts HTTP and maintenance. `New` builds in dependency order (database, tunnel registry, webhook, mail queue, sharing, accounts, transports) and hands each component its collaborators as constructor arguments or options (`sharing.WithTunnels`, `accounts.WithMailer`, ...), so nothing is wired after construction. Each resource is pushed on a release stack as it is built: a failure part-way releases exactly what was built, and `Close` releases everything in reverse. |
| `internal/config` | `REDROP_*` loading and validation. `Config` keeps the core settings (listen address, origins, data directory) at the top and groups every feature's settings in its own struct with its own loader: `Expiry`, `Storage`, `Views`, `ContentMisses`, `Feedback`, `Review`, `Abuse`, `Live`, `Clients`, `Auth`, `Tunnels` (`tunnel.go`) and `Mail` (`mail.go`). |
| `internal/hostclass` | The one Host header classifier: `App`, `ContentApex`, `Artifact` (with its label) or `Invalid` (nested or empty labels under the content domain), after one normalization (lower case, port removed, trailing dot noted). The router, the content handler (`requestOrigin`, page origins, server icons) and the content failure log (`host_class`) all use it. |
| `internal/headers` | Security header names and shared values (`Permissions-Policy`, HSTS, `nosniff`, robots and referrer policies, `ContentForced`), used by the app middleware, the content handler and the tunnel proxy. CSP profiles stay in `internal/content/csp.go` and the app middleware. |
| `internal/domain` | One named string type per vocabulary: content kind, artifact class, artifact status, review round state, report source, status and category, and email status. `internal/store`, the services and `internal/content` use them. `pkg/api` spells the values it publishes as plain strings: `internal/httpapi` converts in its DTO mapping, and a contract test there keeps the two equal. |
| `internal/accounts` | Authentication, sessions, named API tokens, profile/password/TOTP, explicit OIDC identity linking, setup, invite acceptance, and password resets. |
| `internal/accounts/admin.go` | The `Administration` port for user edits, invitations, and reset links. Invite lifetime parsing belongs here, not in HTTP handlers. |
| `internal/sharing` | Upload verification and extraction, publishing, ownership, versions, artifact settings, access grants, lifecycle, content resolution, and maintenance policy. `Service` is a small root (`New`, `Close`) whose public API is split into capability sub-services, each a stateless view of one private `core` and none over about 30 methods: `Artifacts()` (owner artifacts, versions, publication through an unexported `publisher`), `Uploads()`, `Access()` (lookup, gates, view recording, viewer frame), `Files()` (served files, listings, previews), `Feedback()`, `Reviews()`, `Reports()`, `Tunnels()`, `Live()`, `Moderation()` and `Maintenance()`. `core` holds the shared state and only the helpers more than one sub-service uses (ownership, views, change and deletion notices, upload claims). Self-contained subsystems are narrow components the core owns: `signers` (one signer per purpose), `unlockGate` (password rate limits, `unlock.go`), `reportDesk` (report intake and announcements, `reports.go`), `scanQueue` (the upload-check worker, `scan.go`), `liveHub` (`live.go`), `reviewState` (review caches and long polls, `review_state.go`) and `tunnelLink` (the `TunnelRegistry` port, `tunnels.go`). Their rate limiters come from one `security.Limiters` set, so `Close` stops every sweeper at once. Explicit delete, admin delete and the sweep's purge all end through `deleted`, which ends the tunnel connection and wakes live streams and review long polls. |
| `internal/sharing/kind.go` | The artifact-kind policy: `KindOf` classifies an artifact as `plain`, `e2e`, `review` or `tunnel` from its stored class (`artifacts.kind`, migration 13, set once at creation), and `ArtifactKind` answers every per-kind rule: versions, encryption, plaintext files, served paths, the review page, the live app, feedback, and which settings a patch may change. Sharing and content ask it instead of testing kinds and flags themselves. |
| `internal/sharing/views.go` | Safe owner/admin results, version/file/access-log results, and the status/link/purge-time calculation. |
| `internal/sharing/frame.go` | Viewer frame policy: `modeFor` (the only "which kinds get the frame" rule), the direct-view choice, and which versions viewers may open. `ViewerInfo` (views.go) is the viewer-safe panel model. |
| `internal/sharing/feedback.go` | Viewer feedback rules: when an artifact takes comments (`FeedbackOpen`), comment validation and normalization, the per-artifact cap, and the owner's list/resolve/delete (DESIGN.md "Viewer feedback"). |
| `internal/review` | The review guide contract, version 1 (DESIGN.md "Review guides"), pure: a strict JSON reader, `guide.json` decoding with JSON paths, the strict `git diff` parser and its per-side line index, `Check` (the guide bound to its diff's SHA-256 and every anchor), server-derived quotes, the event wire format with its canonical encoding, the event rules (`State.Prepare`, `Room`) and the fold with its projection and owner summary. `guide.schema.json` is embedded for `redrop review schema`. The server and the CLI both use it; `testdata/` holds the fixtures the TypeScript contract (`web/packages/review/src/contract`) runs too. |
| `internal/sharing/review_*.go` | Review rounds: publishing the `review` kind (`review_publish.go`: two members, checked before commit, plaintext only), the reviewer's state and appends with replay and stale-state rules (`review_rounds.go`), the owner's status, events long poll, summary and resolutions (`review_owner.go`), a bounded cache of checked guides keyed by both blob hashes (`review_cache.go`), and the one-slot wake hub for long polls with its global cap (`review_waits.go`). `internal/content/review.go` is the review page, the typed downloads and the two `POST /__redrop/review/*` endpoints; `internal/httpapi/handlers_review.go` and `dto_review.go` the owner routes. |
| `internal/cliconfig` | The CLI's local state, with no package-level variables: config file path, load/save and symlink refusal, the flag > environment > saved-login resolver that `newClient` and `redrop login` share, and the end-to-end key store with its cross-platform file lock. Imported by `cmd/redrop` only, so the server binary never links it. |
| `internal/textsafe` | The one cleaning rule for untrusted text that redrop stores and shows back (feedback, reports, review responses): controls, invisible and bidirectional characters, line breaks. |
| `internal/sharing/live.go` | Live reload (DESIGN.md "Live reload"): in-memory watch-session leases, the per-artifact set of open streams with their limits, and the non-blocking "changed" poke that publishing, rollback, settings, rotation and deletion send. `internal/content/live.go` is the `GET /__redrop/live` event stream: the content access check, rechecked on every poke and keep-alive, and the identical miss for every refusal. |
| `internal/sharing/moderation.go` | The `Moderation` port for metadata listing, revoke/restore, deletion, and server usage. |
| `internal/sharing/reports.go`, `scan.go` | Abuse handling (DESIGN.md "Abuse handling"): visitor reports (link check, limits, caps, network key), the admin queue on `Moderation` (`AdminReport`, whose one link is the one a reporter submitted), and the bounded upload checks that turn findings into system reports after a publication commits. |
| `internal/notify` | The optional operator webhook: a bounded queue, one worker, bounded retries; `Notify` never blocks. |
| `internal/mail` | Provider-neutral `Mailer`, strict STARTTLS/implicit-TLS SMTP, escaped multipart messages, a durable queue with one worker and persisted retries, and report digests. Invite rows hold no body and no token: the worker rotates the invite's hash when it claims the row (`store.ClaimMail`) and renders the email in memory with a link built by the accounts service (`QueueConfig.InviteLink`, from `accounts.InviteURL`). The accounts administrative port atomically commits the invite and its queue row via `store`; the sharing report announcement hook only wakes the mail worker. Offline commands never start a worker. |
| `internal/httpapi` | Fuego routes, authentication and CSRF middleware, cookie handling, input decoding, pure DTO mapping, and RFC 9457 responses. Handlers are grouped into handler sets (`ownerAPI`, `uploadAPI`, `reviewAPI`, `liveAPI`, `adminAPI`), each holding only the narrow interfaces in `ports.go` that its routes call; `New` picks them from the sharing sub-services. The tunnel and report handlers stay on `API` (they need its authentication helpers) with their own ports. |
| `internal/content` | HTTP and HTML presentation on per-artifact subdomains. It reaches sharing only through the five ports in `ports.go` (link access, file reader, viewer feedback, review room, live reload), so no content route can call an owner or administrator operation. `handler.go` holds the entry point (`Handler.ServeHTTP`: content headers, preconditions, then the apex or an artifact host) and the shared helpers; `routes.go` is the routing, as two ordered tables: `preconditions` (paths that are not single-slash, the service worker ban, share assets, redrop icons, the key helper script) and `artifactRoutes` (path, methods, whether a spent miss budget refuses it, whether the slug is resolved first); `apex.go` is `ApexHandler` (landing or marketing page, robots.txt, security.txt, installers); `link.go` serves the artifact link itself (versions, viewer and file pages, gates, preview links, icons). Neutral gates, visitors' cookies, file streaming, directory listings, viewers, and the uniform miss response with its per-client miss limiter. `viewer.go` (viewer page and info panel, with the share build's `frame` entry) and the handler's version paths implement the viewer frame (DESIGN.md "Viewer frame"). `feedback.go` is the `POST /__redrop/feedback` endpoint: origin, content-type, access and per-client limit checks before the sharing service. `e2e.go` serves end-to-end encrypted links: the decrypting viewer page, ciphertext objects, and redrop's service worker, built from `web/packages/security-core/src` and served at its stable URL (`webcontract.E2EWorkerPath`); `intake.go` serves the app-origin intake and its helper the same way, through one `serveStable` for every script and stylesheet at a stable URL. `browse.go` is the code browser (`/__redrop/browse/`, `/__redrop/source/`, DESIGN.md "Code browser") over the sharing service's preview helpers (`preview_*.go`), and `preview_routes.go` owns where its views live; `browse_view.go` is its typed page model; file classification comes from `internal/webcontract`, generated from `web/packages/design/specs/file-types.json` for both browsers. `e2e_browse.go` serves the encrypted code browser page, which decrypts and lists in the browser (DESIGN.md "Encrypted code browser"). `file.go` builds the file page's data, which `pages.go` only renders. Routes, query parameters and shared limits come from `internal/webcontract`, generated from `web/packages/design/specs/share-contract.json`. |
| `internal/tunnel` | Live `redrop tunnel` connections (DESIGN.md "Tunnels"): the in-memory registry with per-user, stream and byte limits, the yamux session over each CLI's WebSocket, and the reverse proxy with its header rules. The API hands it upgraded connections, the content handler hands it requests that passed the access check (`content/tunnel.go`), and the sharing service reports access changes; it imports none of them. |
| `internal/store` | SQLite records, queries, transactions, quotas, atomic view consumption, and consistent database snapshots. One `*sql.DB` shared by domain repositories (`Artifacts()`, `Views()`, `Uploads()`, `Users()`, `OneTime()`, `Mail()`, `Reviews()`, `Reports()`, `Feedback()`, `Tunnels()`), each owning its tables and reached only through its accessor: `Store` itself has just the connection (`DB`, `Tx`), the accessors, and the cross-domain lifecycle and maintenance (`Close`, `Backup`, `Cleanup`, `Stats`). An artifact's class is its own column (`artifacts.kind`); a tunnel created since migration 13 has no version row, and the read path gives it kind `tunnel` and its creation time as published. Schema migrations are `migrations/NNNN_*.sql`, embedded and applied in order; file NNNN is `PRAGMA user_version` NNNN, and `testdata/schema.golden` pins the resulting schema. `ArtifactForServing` is the content path's lookup, without the two per-row totals over all versions that owner views read. |
| `internal/blob` | Content-addressed file storage, garbage collection, and a running total of stored bytes (`Usage`; GC sweeps measure it). A per-store mutex orders each blob's reuse against its removal, so GC can sweep without the publication slot (`sharing.Maintenance.CollectGarbage` holds it only for the reference snapshot). |
| `internal/security`, `internal/netutil` | Password hashing, signed grants, fixed-window and token-bucket limiters, and trusted-proxy client resolution. `security.Limiters` creates a component's fixed-window limiters and stops all their sweepers with one `Close`; token buckets have no goroutine. |
| `internal/ids` | Random identifiers and the artifact slug format: the embedded EFF wordlist, `Slug` (mints four-word slugs), and `ValidSlug`, the only slug syntax check (word and legacy formats). |
| `internal/apperr` | Transport-independent error kinds and user-safe messages, with private causes for logging. |
| `internal/dashpaths` | Dashboard destinations minted or used by the server. Its test checks the corresponding declarations in `web/apps/dashboard/src/app/paths.ts`. |
| `internal/web`, `internal/webui` | SPA/install/download delivery and the embedded Vite output. |
| `internal/brand` | The redrop icons and their HTTP serving. `iconsrc` describes the mark once and generates the SVG, ICO, and Apple touch icon using only the standard library. |
| `internal/readiness` | The `/readyz` checks: named checks (the database answers, `REDROP_DATA_DIR` takes writes) run in order within a time limit, one round at a time, sharing its result with probes that arrive during it or within a second after it. The composition root wires the checks; `httpapi` only reports the failed check's name. |
| `internal/janitor` | Maintenance scheduling (through its `Maintenance` port, `sharing.Maintenance`) and daily SQLite snapshots. |
| `internal/e2e` | The end-to-end encryption format (DESIGN.md "End-to-end encrypted links"): keys, key checks, segmented AES-256-GCM objects bound to artifact, version and path, the manifest, and link fragments. The CLI encrypts with it; `web/packages/security-core/src` is the browser's decryptor, kept in step by `testdata/vectors.json` and `testdata/fragments.json`. |
| `internal/contenttype` | The extension and sniffing rules for Content-Type, shared by the server (plain uploads) and the CLI (end-to-end encrypted ones). |
| `internal/markdown` | Client-only Markdown conversion, escaped raw HTML, parsed-output sanitization, local-reference reporting, and a portable document template. Never used by the content server. |
| `pkg/api`, `internal/client`, `cmd/redrop` | Public JSON DTOs, the reserved upload-path constant and the publication-busy problem code, the Go API client, typed publishing options/errors, shared confined `fs.FS` bundle packing, and CLI behavior. `cmd/redrop` has no global state: `newRootCmd` creates one `rootOpts` that every command receives, `flags.go` holds the shared flag groups (`contentFlags`, `viewerFlags`, `accessFlags`, whose single `Resolve` validates TTL, password and view-limit flags for share, set, review publish and tunnel), `exitcodes.go` is the one exit-code table (checked against `guide.md`, which `go generate ./cmd/redrop` also writes out as `docs/CLI.md`), and the commands are split by purpose (`share.go`, `manage.go`, `views.go`, `info.go`, `auth.go`). `internal/client/review.go` packs and publishes reviews and reads rounds; `cmd/redrop/review*.go` are the `redrop review` commands, the monitor loop (`review_wait.go`) and the framing of untrusted answers (`review_output.go`). |
| `internal/boundary` | Tests only: `pkg/api`, the module's one public package, imports no `internal/` package; `cmd/redrop` imports no server package (`internal/sharing`, `store`, `httpapi`, `content`, `app`, SQLite, Fuego); `internal/store` imports no service or transport (`sharing`, `httpapi`, `content`, `janitor`, `app`), `pkg/api`, `net/http` or Fuego, even transitively; `internal/sharing` imports neither transport nor Fuego, and no `net/http` of its own; `internal/httpapi` imports no `internal/store` of its own; and only `internal/httpapi` imports Fuego. The rules are a table in `boundary_test.go`. |
| `internal/docpaths` | Tests only: every repository path quoted in backticks in `docs/*.md` and `README.md` (those starting with `internal/`, `cmd/`, `pkg/`, `web/`, `docs/`, `scripts/` or `system-e2e/`, globs and `{a,b}` allowed, or a Go `package.Name`) exists, apart from a short allowlist of intentional examples. |

### Request flow

```text
app host router
  -> httpapi security/logging middleware
  -> authentication + CSRF + route capability check
  -> handler: decode -> service call -> DTO conversion
  -> accounts or sharing
  -> SQLite and blobs
```

Services return `apperr` errors. `httpapi/errors.go` maps their kinds to HTTP status and problem details once. Fuego decoding/validation errors retain their framework mapping. The content transport maps the same application errors to gate or error pages rather than JSON.

### Domain results and privacy

`httpapi` no longer imports storage records. Its `dto.go` is a pure adapter without clocks or service callbacks.

```go
type Artifact struct {
    ArtifactMeta
    URL string
}
type AdminArtifact struct {
    ArtifactMeta
    OwnerUsername string
}
type Moderation struct { *core } // sharing's metadata-only sub-service
type Administration struct { s *Service }
```

`ArtifactMeta` contains safe metadata, including computed status and purge time. It contains no slug, password hash, or access generation. Owner results add the secret URL. Moderation methods return only `AdminArtifact`.

The `adminAPI` receiver holds `*accounts.Administration` and `*sharing.Moderation`, not the owner services. An admin endpoint therefore cannot accidentally call an owner result mapper with an `adminView` flag omitted. Reflection tests pin the admin result fields and receiver dependencies. Integration tests check that the HTTP result's URL remains empty, as required by the existing JSON contract.

`accounts.Principal` has private storage fields and identity/capability accessors. `User`, `Me`, `Token`, `Invite`, and `Identity` expose no password hashes, TOTP secrets, or token hashes. Only creation/enrollment results carry the corresponding one-time secret.

The user list uses `store.ListUsersWithUsage`. Separate aggregates count artifacts and sum retained version bytes, avoiding duplicate artifact counts through the version join. Listing users takes one query instead of two extra queries per account. Usage failures now propagate rather than appearing as zero usage.

OIDC discovery warms up when serving, not when constructing an application to generate OpenAPI or mint an offline link. Discovery still retries on use. Offline invite/reset commands go through the accounts administrative port.

### Boundaries deliberately retained

The content transport still consumes storage-shaped content records through the sharing service. Replacing that established path with opaque handles would touch streaming, templates, and gate handling without changing the requested dashboard boundary. It is a possible separate refactor.

The service-local `mapStore` functions remain separate. Sharing owns quota wording; accounts owns one-time-link failures. A generic mapper in storage would couple persistence to application policy merely to deduplicate a few lines.

## Frontend module map

The frontend uses Effect 4.2.1 throughout. `effect` permits compatible updates from `^4.2.1`; `@effect/platform-browser` and `@effect/atom-react` are pinned to `4.2.1`, and the lockfile fixes the installed graph. There are no Effect v3 platform packages, TanStack Query, openapi-fetch, or zod dependencies.

```text
web/apps/dashboard/src/
  main.tsx                         React entry, providers, router, session watcher
  api/
    redrop-api.ts                  HttpClient service, Layer, call/probe, request encoding
    errors.ts                      RFC 9457 -> Schema.TaggedError union; safe display messages
    codecs.ts                      Timestamp, list envelope, successful command response
  runtime/
    runtime.ts                     AppLayer, Atom.runtime, one AtomRegistry, query/mutation helpers
    notifier.ts                    Effect notification service backed by sonner
    use-keep-previous.ts           Display previous rows across filter atom changes
  app/
    router.tsx                     Lazy route table and guarded prefetch
    guards.ts                      Session, guest, and admin capability guards
    paths.ts                       SPA path declarations and safe login destinations
    session-watch.ts               Session loss/identity change and focus rechecks
    providers.tsx                  Registry, theme, tooltip, and toaster providers
    route-error.tsx                Route/data/chunk/render failure boundary
    layouts/                      Public shell, signed-in navigation, user menu
  features/
    auth/                          Config, password/TOTP login, logout, SSO navigation
    onboarding/                    First-run setup, invite acceptance, password reset
    artifacts/                     List, settings, versions, files, log, owner preview, and web upload
      upload/                      Pick -> plan (CLI skip and entry rules), tar writer, hashing in a worker, upload engine, atoms, hooks
    tokens/                        Token creation/revocation and CLI instructions
    account/                       Profile, password, TOTP enrollment/QR, SSO identities
    admin/                         Usage, users, invites, metadata-only artifact moderation, abuse queue
    reports/                       Public abuse report form (/report)
  components/                     Generic tables, dialogs, copy fields, form errors, stat cards
    ui/                            shadcn primitives
  hooks/                          Generic clipboard and debounce hooks
  lib/                            Form bridge, formatting, and class-name utilities
```

`web/packages/review/` is the review guide page (DESIGN.md "Review guides", "The page"), the share build's `review` entry (`src/entry.tsx`) and a standalone demo (`npm run build:review-demo`, `demo/`), both mounted by `src/mount.tsx`. Under `src/`, `contract/` is the TypeScript side of the guide and event contract (dependency-free decoders over a small `Result` type in `decoder.ts`, a strict JSON reader, the shared fixtures runner; the review and landing pages bundle no Effect), `diff/` the strict diff parser, `guide/` decoding and anchors, `responses/` the session (a server projection, pending events and an ordered outbox over a `ReviewTransport`), `http/` the production shell decoder, member fetcher and HTTP transport over the two review endpoints, `demo/` a transport that behaves like the server, `hooks/` what components read, and `ui/` the React page.

Each feature has `schemas.ts`, `endpoints.ts`, `atoms.ts`, and its pages/components. No barrels or per-endpoint wrapper hooks are required. Cross-feature imports share existing concepts, such as `Me`, auth providers, and the account-creation password rules, rather than duplicating them.

### Effect data flow

```text
component -> atom-react hook -> feature atom
  -> pure form-to-request mapper
  -> feature endpoint function
  -> RedropApi Context.Service
  -> BrowserHttpClient.layerFetch
  -> Go JSON API
  -> Effect Schema decode -> domain value / tagged error
  -> AsyncResult and declared invalidation / notification policy
```

`AppLayer` composes `RedropApi` and `Notifier` over `BrowserHttpClient.layerFetch`. This export exists in `@effect/platform-browser@4.2.1`; it re-exports the fetch implementation supplied by Effect. There is no need for an XHR client for this dashboard.

`RedropApi` has `call` and `probe`. It hides the `/api/v1` prefix, path-segment encoding, query encoding, CSRF header, JSON Schema encoding (or a raw `bytes()` body for upload chunks), response Schema decoding, timeout (30 s unless a call raises it, as upload chunks do), non-JSON proxy errors, and the session-recheck policy. Features describe calls and never manipulate `HttpClientRequest` or HTTP responses themselves.

Every consumed request body and response has a feature Schema. Successful commands without payloads still decode the `{ok: boolean}` response. Timestamps decode to `Date`; nullable list envelopes become arrays in endpoint adapters. A malformed successful response is a contract defect, not a user input error. Its public error omits the raw response body, which could contain a secret.

`api/errors.ts` maps server status codes to a closed `Schema.TaggedError` union. Problem `title` becomes the machine code and `detail` becomes the user-safe message. `totp_required` is converted inside auth endpoints to the successful `TotpRequired` variant. Components never inspect problem status codes to implement the login steps.

### Atoms, invalidation, and identity

There is one registry outside React. Both route guards/loaders and `RegistryContext.Provider` use it. A loader cannot accidentally fill a separate cache from the one React reads.

Queries use `Atom.family` when parameterized. Mutations take form values or user choices, not request bodies. Their declarations specify success messages, inline-versus-toast failure handling, and typed `Reactivity` invalidation keys.

Keys are feature-wide: `artifacts`, `tokens`, `identities`, `admin`, `onboarding`, `authConfig`, and `session`. Effect 4's record-form invalidation also fires its bare key, so this design does not pretend to provide per-ID invalidation. Only mounted reads refetch; idle reads live for 60 seconds. Mutation atoms have zero idle TTL. There is no polling, optimistic cache manipulation, or persistent browser cache.

Filters live in react-router search parameters. Effect Schema parses allowed statuses, `Atom.family` selects the read, and `useKeepPrevious` retains the displayed rows during a filter change. The search input debounces URL writes. `Atom.searchParam` was rejected because it changes browser history outside react-router.

A protected 401 invalidates `session`, which re-reads `/me`. It does not itself sign anyone out: the same status also means a wrong current password. `probe`, used for `/me`, maps 401 to `Option.none` without invalidation, preventing a loop. Credential-entry endpoints suppress the recheck. The session watcher reloads to login only after confirmed session loss; it also rechecks on focus for changes made in another tab.

Successful sign-in, setup, and invite acceptance use full navigation. Confirmed sign-out or a changed signed-in identity also discards the page. This intentionally destroys all atoms, so a new account cannot inherit the previous account's displayed data. It costs one page load instead of maintaining a second set of cache-reset rules.

### Web upload

`features/artifacts/upload/` holds the dashboard's publishing (DESIGN.md "Web uploads"). `pick.ts` lists a drop or a picker's files (the only DOM code); `selection.ts` turns them into a plan with the CLI's kind, skip and entry rules (`skip-rules.ts`); `tar.ts` and `hashing.ts` stream a bundle's tar.gz and hash it with `@noble/hashes` (plain JavaScript, so the CSP needs no WebAssembly), which `hash.worker.ts` runs in a same-origin module worker behind the typed messages of `hash-protocol.ts`; `content.ts` turns a plan into the bytes, size and hash the engine sends; `engine.ts` runs the chunked, resumable protocol over the feature's endpoint functions as Effects, so cancelling is fiber interruption. `atoms.ts` declares the publish mutations and a progress atom per target; `hooks.ts` gives components `useSelection` and `usePublish`. Components under `components/upload/` render the drop zone, form and progress and call only those hooks. `mutation` passes its `FnContext` to `run` so a mutation can write such a progress atom; failures with a user-safe message (an `ApiError`, or the upload's `SourceError`) toast centrally.

### Forms and secrets

`schemaResolver` connects `Schema.toStandardSchemaV1` to `@hookform/resolvers/standard-schema`. React Hook Form holds the Schema's encoded inputs, often strings. Submission receives decoded values, including numbers and trimmed text. Cross-field Schema issues attach to the appropriate field.

`useFormSubmit` uses promise-exit mode, displays typed failures at `root.server`, and resets the mutation atom in `finally`. This clears both the last argument and result, because `Atom.fn` retains both. Passwords remain only in their form or the short-lived login TOTP step. Creation dialogs copy one-time results into their own state, then disappear on close. Secrets decode as `Redacted`, and no secret is persisted to browser storage or included in a toast.

The token dialog shows a one-line setup command that contains the new token, at the owner's request: `curl … /install.sh | REDROP_TOKEN='…' sh` or `$env:REDROP_TOKEN='…'; irm … /install.ps1 | iex`. `features/tokens/setup-command.ts` builds it from the canonical `public_url` and quotes the token for POSIX sh or PowerShell. The installers move the token out of the environment before running anything else, pipe it to `redrop login --token-stdin` (never argv), and the PowerShell installer clears `Env:REDROP_TOKEN` on success or failure so it cannot shadow the saved login. The dialog warns that the command lands in shell history and names the prompting `redrop login --url ...` alternative.

Settings use explicit `keep`, `set`, and `remove` choices so opening a form does not extend expiry or remove a password. The live version supplies the SPA flag because the artifact DTO does not contain it. Explicit TTL choices are relative to submission time, not idempotent absolute timestamps. The server remains authoritative about TTL policy and limits.

### Routing and presentation

Public routes are `/login`, `/setup/:token`, `/invite/:token`, `/reset/:token`, and `/report` (the abuse report form, open whether or not anyone is signed in). Signed-in routes are `/artifacts`, `/artifacts/:id`, `/tokens`, and `/account`. `/admin` contains overview, users, invites, artifact metadata, and abuse report pages, guarded by `can_admin`, including the SSO-only administration setting.

Every page is a lazy route. The eager shells have Suspense fallbacks, and the root provides an initial hydration fallback and an error boundary. Since matched loaders run concurrently, artifact prefetch loaders await the session guard themselves before requesting private data. The HTTP service remains the authorization boundary even if a UI guard fails.

Shared components have no feature imports. Tables retain textual labels; status is never color-only. Stats use labeled numbers and single-measure progress indicators rather than charts with categorical color. The shadcn/ui variables come from the `dashboard` section of `web/packages/design/specs/tokens.json` (`web/packages/design/src/theme.gen.css`), with Geist from `@fontsource-variable`. The theme provider selects `.light`/`.dark`. Dashboard login and Go share-page theme screenshots now run in CI; this does not replace authenticated dashboard, OIDC or cross-engine interaction testing.

### Presentation generation

`web/scripts/gen-tokens.mjs` is dependency-free and offline. It validates
sRGB colors and aliases, both theme role sets, font stacks and dimensions.
Contrast checks composite alpha against the actual surface and require 4.5:1
for text and 3:1 for focus rings. `npm run gen:tokens` writes:

- `web/packages/design/src/tokens.css`, browser variables with system and explicit themes.
- `web/packages/design/src/email-tokens.ts`, typed literal colors and pixel dimensions.
- `web/packages/security-core/src/page-tokens.gen.ts`, the tokens of the decrypting worker's own pages (`worker-pages.ts`).
- `web/packages/design/src/theme.gen.css`, the dashboard's shadcn/ui theme: OKLCH colors
  and `--radius` under shadcn's names, with the same system and explicit
  dark selection. Its contrast floors are checked on the sRGB conversion.
Do not edit those generated files. The dashboard imports its theme, plus
the shared variables and recipes for its focus outline; Vite minifies its
production CSS. Share pages get their CSS from
the share build: `web/apps/share/src/styles/pages/{card,file,viewer}.css` import the
generated variables, the recipes and the share-only layout parts
(`card.css`, `frame.css`, `panel.css`, `media.css`) in order, and each
page kind links the one minified stylesheet its entry emits. No Go page
embeds CSS.
React Email uses the generated literals at export time and keeps its own
email-specific layout, inline light fallback and optional dark-mode CSS.

After changing tokens or CSS sources, run `npm run gen:tokens` followed by
`npm run gen:emails` in `web/`. `check:tokens` checks both generated files
and their generated-file headers. `npm test`
also rejects invalid tokens, copied palettes, insufficient contrast and
undefined `var(--rd-*)` references in shared/share CSS, dashboard sources,
Go templates and email components. Token names come from the data, not a
second inventory in the generator; contrast pairings remain code policy.
The `--rd-*` namespace is reserved for generated design tokens; the
dashboard's generated shadcn variables keep shadcn's unprefixed names. Player height
and playback progress use `--viewer-*` properties for their runtime values.
Go mail tests pin
complete escaped message snapshots under `internal/mail/testdata`; update
those deliberately with `UPDATE_MAIL_SNAPSHOTS=1 go test ./internal/mail -run
TestEmailSnapshots` after reviewing the template changes. Revert token source,
generator, adapters and generated outputs together to roll back presentation.
There is no data migration.

## Adding a feature

1. Add `features/<name>/schemas.ts`. Re-export the generated wire Schemas the feature consumes from `src/lib/openapi.gen.ts` (run `npm run gen:api` after the Go change), and add form Schemas, defaults, and pure request mappers. Where the dashboard reads more than the OpenAPI document declares (an enum declared as a plain string, a secret, a Go pointer that is null on the wire), replace those fields with `narrow` from `src/api/codecs.ts`; `npm run typecheck` fails when a replacement names a field the API lacks or reads a type the API does not send.
2. Add `endpoints.ts`. Use `RedropApi` and encode every JSON body with its request Schema. Decode responses with their response Schemas. Keep URLs and envelopes here.
3. Add `atoms.ts`. Declare a typed `Reactivity` key, then query/mutation atoms and invalidation/toast policy. Choose inline form errors for submitted forms. Keep secrets transient.
4. Add pages/components that use atom-react hooks and `useFormSubmit`. Register lazy routes and any navigation in `app`. Shared components must remain domain-independent.
5. Add Schema/mapper tests, fake-HttpClient tests for failure behavior, and live contract coverage. Run all checks below.

For a backend operation, start with a service-owned input/result and its authorization/business rules. Implement the store operation if needed, then add pure mappings in `httpapi/dto.go` and a thin handler/route. Use session-only permissions for account/token management. Admin artifact operations must stay on `Moderation` and return `AdminArtifact`. Regenerate the OpenAPI snapshot with `npm run gen:api` and update the corresponding frontend Schemas/tests.

Oxlint enforces the dependency boundary: only endpoint modules, the API implementation, runtime composition, and tests may import the HTTP implementation. Generic shared components cannot import features. The fence was tested with violating imports, not merely configured.

## Rationale and synthesis

### Problem and grounding

The original Go package split was useful, but services returned storage records. HTTP mapping called back into services for status/link policy and blanked admin links with an `adminView` boolean. Invite TTL policy lived in a handler. User usage silently ignored errors and caused per-user queries. The frontend entry point and query client imported files that no longer existed.

Grounding traced app-host and content-host requests, authentication/CSRF, publishing, gate decisions, DTO mapping, SQLite reads, and CLI/e2e dependencies. The backend integration tests established the initial baseline. These observations, not a package-naming preference, determined which boundaries changed.

### Candidates considered

The first sketch compared three complete arrangements:

| Candidate | Decision |
| --- | --- |
| Feature folders with domain-owned Go views and form-value mutation hooks | Base. It placed endpoint, validation, cache, and UI ownership together without putting request bodies back into components. |
| Resource-option modules plus route folders and separate administrative ports | Kept the administrative ports and guarded prefetch. Rejected a new status-filter error response and a large content-handle rewrite because they would change behavior or expand the refactor. |
| Three large files per feature, opaque content handles, and new storage coordination | Kept the credential-401 distinction and the observation that SPA belongs to a version. Rejected the wider storage rewrite and handwritten copies of every generated type. |

An independent first-round comparison also preferred the feature-folder candidate. When the owner changed the frontend stack, the TanStack/zod sketch was discarded rather than patched with a second state system.

The second, Effect-only sketch compared one shared API service/runtime against separate API services/runtimes per feature. A third candidate did not complete because its runner was rate-limited. The shared-service candidate became the base: its small `call`/`probe` interface hides transport decisions without requiring an extra service wrapper for every endpoint. Its compiling spike also exercised errors, Schema encoding, family equality, and invalidation behavior against installed Effect 4.1.4.

Both completed candidates agreed on a shared registry, tagged errors, Schema-backed forms, and transient secrets. The synthesis adopted immediate mutation reset in addition to zero idle TTL, retained the existing router-loader model with guarded prefetch, and used full navigation for identity changes instead of retaining stale account data while refetching it. These choices avoid per-feature identity-cache coordination.

### Effect alternatives rejected

- `@tim-smart/openapi-gen@1.0.5` was run against this OpenAPI snapshot. It emitted v4 import paths but plain TypeScript interfaces, not Effect Schemas, and the output had two undefined `UnknownInterface` references. It therefore could not satisfy the request/response runtime-validation requirement. Schemas were first handwritten per feature, locked to generated OpenAPI types at compile time. That described every DTO three times (the Schema, the generated type and the lock entry), so the dashboard now generates its wire Schemas with an in-repo generator (`web/scripts/gen-openapi-schemas.ts`, no dependencies) from the same document, and feature schemas only narrow the fields the document cannot describe.
- Separate `ManagedRuntime` execution for loaders would introduce a second runtime next to atoms. Loaders read the existing registry instead.
- Per-feature service Layers are useful when they own separate implementations or policies. Here endpoint functions already own the feature's typed operations. Adding service classes around those functions would mostly forward calls to the same transport.
- A handwritten Effect `HttpApi` definition would duplicate the Go route contract and its error declarations. Revisit it if a working v4 generator can derive the runtime contract.
- Effect v3 packages and a mixed TanStack/Effect cache were excluded by the owner's stack decision.

The implementation did not reveal a repeated boundary failure requiring another architectural rewrite. Local deviations were the unusable generator, explicit secret reset, guarded prefetch, and reading SPA from versions. No new server DTO field or endpoint was needed.

## Development and checks

```sh
# Repository root
npm --prefix web ci
go vet ./...
go test ./...
go test -race -shuffle=on -count=3 ./...   # what CI runs

cd web
npm run typecheck
npm run lint
npm test
npm run build
npm run test:browser  # Playwright on local in-memory Go fixtures; no shared service
npm run gen:api
# Explicitly targets disposable development state, not production:
BASE=http://127.0.0.1:8080 npm run check:contract
```

Tests must be deterministic: no wall-clock assertions, no unseeded randomness, no fixed ports, and every wait is on an event or a generously bounded poll that fails only on a real hang. CI runs the Go suite three times in shuffled order with the race detector, so order dependence fails a pull request instead of showing up later as a flake. A failing shuffled run prints its `-shuffle` seed; rerun with `-shuffle=<seed>` to reproduce the order.

`go generate ./internal/brand` regenerates `internal/brand/icons/` from `internal/brand/iconsrc`. A test fails when the committed files differ from the generator output. The Vite dev server reads the same directory as its public directory. The build does not copy it, because the Go server serves the icons at the root.

`npm run test:browser` runs the pinned Playwright browsers against an
in-memory Go test server that uses the production templates, CSP builders,
embedded dashboard and embedded share build. Chromium captures 40
light/dark, JS/no-JS screenshots at desktop and phone widths and checks
generated colors, overflow, native media fallback, image sizing and frame
stylesheet isolation. Chromium, Firefox and WebKit then run the share gates:
the apex policy lists exactly the manifest's files, the entry and its lazy
chunk load without CSP violations through keyboard and touch with storage
blocked, only exact asset paths answer, the cold-load gzip size stays within
budget, and the page works without JavaScript or with a failed chunk. The
same command runs the manifest validation and missing-manifest startup
tests, and `TestViewerBrowser`: the production content handler on disposable
state, with `*.localhost` artifact hosts, gates the plaintext viewer (exact
entry CSP, frame following, unchanged frame bytes, feedback quote and
version, live reload and its single reconnect after a restart, view
counting) and the file page's media player (desktop and phone, light and
dark, keyboard, native fallback, failure message, image zoom, raw and
download bytes) in Chromium. `TestPagesBrowser` loads every page kind,
including the encrypted viewer and the key intake, with and without
JavaScript under its exact policy, and `TestE2EBrowser` runs the encrypted
viewer's no-JS, storage-failure and navigation-guard cases in all three
engines (`npm run test:browser:e2e` runs it alone). Install browsers once with `npx playwright install chromium firefox
webkit`. `REDROP_BROWSERS=chromium` limits the engines. `CHROMIUM` names a
Chromium executable to use instead of Playwright's, launched with its sandbox
on; without it Playwright's Chromium runs without a sandbox, approved for
these local disposable fixtures only. `REDROP_SCREENSHOTS` keeps the PNGs
and their JSON summary. Every context is fresh and closed afterwards. The
independent hostile-artifact probe in `scripts/e2e-browser.mjs` remains
unchanged.

The Go sharing tests and encrypted-browser unit tests both read
`internal/sharing/testdata/browse-listings.json` for README choice, immediate
children, bytewise ordering and page boundaries. Encrypted DOM tests compare
layout, folder, README and file sections with the Go goldens under
`web/apps/share/src/browse/testdata`. They compare tags and attributes, including
classes, ids, data attributes and ARIA, ignoring text and route values.
Explicit exceptions cover SSR-only metadata and fallback notes, the absence
of plaintext raw URLs and image lists, the encrypted download button and
preview body wrappers. Both browsers read CSS's `--browse-stacked` flag to
collapse the folder column; there is no second JavaScript breakpoint.

`npm run gen:api` refreshes `openapi.json` and regenerates `apps/dashboard/src/lib/openapi.gen.ts`, one Effect Schema per component schema (`web/scripts/gen-openapi-schemas.ts`, no dependencies; `check:generated` fails on drift). Integers decode as `Schema.Int` and `date-time` strings as `Date`; every call is marked pure, so schemas the dashboard never uses are dropped from the bundle. Feature schemas use the generated Schemas as they are, or replace a few fields with `narrow` (`src/api/codecs.ts`): literals for an enum the document declares as a plain string, `Redacted` for a secret, refined list items, and `NullOr` for a Go pointer, allowed only for the fields named in its `nullable` option because OpenAPI cannot mark a `$ref` nullable. `narrow` checks at compile time that each replacement names a generated field and decodes only JSON that fits what the API declares there (an object may read fewer members, optional where the API's are); `src/api/codecs.test.ts` holds type-level tests for it. Dashboard unit tests sit next to their code (`src/**/*.test.ts`, fixtures in `test-support.ts`); `test:dashboard` runs all of them, and they typecheck with `tsconfig.scripts.json` so app code keeps browser-only types. `check:contract` runs the actual endpoint functions and Schemas against a server. It logs in/out, round-trips settings, creates/revokes a token and invite, and publishes a folder and a new version through the web upload engine, then deletes them. It is not a production health probe. Its defaults match the disposable e2e fixture; override credentials through the documented environment variables when appropriate.

`./scripts/dev-server.sh` rebuilds the dashboard before the Go binary, builds the CLI targets with `scripts/build-cli.sh` (the script the image and the release job run too), and restarts the LAN-only development unit. It does not echo the bootstrap URL. The requested fresh e2e workflow must target only the development unit's data directory (`$REDROP_DEV_ROOT/data`), with the development unit stopped before reset. Never reset a production data directory to run tests.

`npm run build` runs two Vite builds with separate module graphs. The dashboard (`apps/dashboard/vite.config.ts`) goes to `internal/webui/dist`; the share build (`vite.share.config.ts`, explicit entries under `web/apps/share/src/entries/`, `web/packages/review/src/entry.tsx`, and `web/apps/marketing/src/entry.ts`, plus workers under `web/packages/render-workers/src/`) goes to `internal/content/ui/dist` with a `manifest.json`. Each build removes only its generated files, retaining the tracked `.gitkeep`; stale fingerprinted chunks do not accumulate. `npm run check:share` then runs `check-share.mjs`, which checks the share inventory (the nine entries `page`, `gate`, `frame`, `file`, `encrypted`, `browse`, `encrypted-browse`, `review` and `marketing`, and the `highlight` and `markdown` workers), per-entry gzip budgets (35 KiB startup JS, 20 KiB CSS, and 20 KiB for lazy chunks such as the file page's media player, which no other entry can load; the React review page 156 KiB startup JS, 20 KiB lazy and 72 KiB of woff2 fonts, which no other entry can reach; the landing page 12 KiB startup JS, 162 KiB for its lazy islands and 28 KiB CSS; the React pages' shared libraries are the named chunks `react-vendor` and `ui-vendor`), the code browser's budgets (highlight worker 100 KiB plus 30 KiB per grammar chunk, Markdown worker and sanitizer 120 KiB, none of them reachable from another page) and that no script references a remote URL other than a few inert library strings, the dashboard API or a source map; and `check-security.mjs`, which checks that both encrypted entries import their guard chunk first and the viewer bootstrap loads nothing lazily, and that the three classic security scripts in `dist/security/` (the worker, the intake and the helper) are self-contained classic scripts within their size budget, with no remote URL, dashboard API, source map or `eval`. The names of the entries, workers and security scripts, the reserved routes and query parameters, the feedback and quote limits, the live reconnect delay and the icon registry are generated for Go and TypeScript from `web/packages/design/specs/share-contract.json` and `web/packages/design/specs/icons.json` (`npm run gen:contract`; `npm run check:generated` fails on drift); Go reads them from `internal/webcontract`, and a Go test checks that a build holds exactly those names. File labels, icons, Markdown eligibility and prose wrapping come from `web/packages/design/specs/file-types.json`; `npm run gen:file-types` generates `internal/webcontract/file_types_gen.go` and `web/packages/design/src/file-types.gen.ts`, and `check:file-types` rejects drift. The share build may bundle only the pinned preview packages (highlight.js, markdown-it and its dependencies, DOMPurify) from `node_modules`. `web/packages/design/specs/preview-policy.json` is the single source of the share-preview limits: `npm run gen:policy` generates `internal/sharing/preview_policy_gen.go` and `web/packages/design/src/preview-policy.gen.ts`, and `npm run check:generated` fails on drift. The drift checks compare files outside `web/`, so they are not part of `npm run build`, which the image's web stage runs with only `web/` present; CI runs `check:generated` on the full checkout before building. The share build checks every emitted chunk's modules by the entries that load it (`web/scripts/share-graph.ts`): a chunk any entry other than `review` or `marketing`, or any worker, loads may hold only `web/apps/share/src/`, `web/packages/security-core/src/`, `web/packages/render-workers/src/`, `web/packages/design/src/`, `web/packages/ui/src/styles/recipes.css` and the pinned preview packages, so dashboard code, React and Effect cannot enter those pages even transitively or through a shared chunk; only chunks the review entry alone loads may also hold `web/packages/review/src/`, the `@redrop/ui` primitives and the review page's packages (and never `web/apps/share/src/` or `web/packages/security-core/src/`, DESIGN.md "Share build assets"). Neither React page may bundle `effect` or an `@effect/*` package, nor anything from `web/apps/dashboard/`. The build also fails when the landing page bundles a component file that `web/apps/marketing/src/marketing.css` does not list in an `@source` line, since Tailwind would then omit that component's utility classes (`assertMarketingSources`). `npm run check:dashboard` holds the dashboard's main chunk to 250 KiB gzip. The review guide's limits come from `web/packages/design/specs/review-limits.json` (`npm run gen:review-limits` generates `internal/review/limits_gen.go` and `web/packages/design/src/review-limits.gen.ts` and checks them against `internal/review/guide.schema.json`), and the golden cases in `web/packages/design/specs/byte-format.json` fix one byte-size format for `internal/humanize` and `formatBytes` (`@redrop/artifact-views/format`). The dashboard, the review page and the landing page share one Tailwind base, `@redrop/ui/tailwind-base.css` (animations, the generated tokens and shadcn/ui theme, one `dark` variant for `.dark` and `[data-theme=dark]`, and the utility mapping). oxlint enforces the workspace boundaries on import spelling. Build the frontend before compiling a server binary: the server refuses to start without a valid share build. Offline administration commands and `openapi` do not need it. Go unit fixtures supply the explicit manifest in `internal/content/ui/uitest`.

## Operational assumptions and remaining risks

This is an architecture/dashboard change, not a production deployment or a production-readiness certification. No repository push, image publication, PR, or production deployment is part of it.

- The operator owns DNS/TLS for the separate app/content domains, trusted-proxy configuration, OIDC provider configuration, quotas, and resource limits. The LAN development server intentionally does not exercise production Secure cookies or TLS.
- Existing janitor snapshots cover SQLite. Recovery also needs blobs and the signing secret; protect and back up the whole data directory with permissions restricted to the service operator. Restore consistent snapshots, and do not delete persistent data during upgrades or rollback.
- Rollback must use a matching server/dashboard/CLI artifact, and a whole-data-directory backup from before the upgrade when the release added a migration. `store.Open` refuses a database whose `user_version` is above the migrations it knows (`store.ErrSchemaTooNew`) and leaves it unchanged. [OPERATIONS.md](OPERATIONS.md#rollback-across-migrations) lists what each migration means for a rollback.
- Production Docker Compose packaging, pinned production images, and publishing/security-scan CI remain work outside this pass; they are prerequisites before claiming the global production delivery bar is met.
- Browser rendering, keyboard/mobile flows, third-party-cookie behavior of embedded previews, and a real OIDC round trip were not exercised. The owner explicitly skipped installing browser test tooling. Runtime atom APIs are marked unstable upstream, so upgrades require the test and contract suite. Clipboard access on a plain-HTTP LAN origin may be unavailable; copy fields allow manual selection.
- Wire Schemas are generated from the OpenAPI snapshot, but the snapshot declares most enums as plain strings, no value ranges, and no nullability for Go pointers, so the feature schemas narrow those fields by hand. Keep the live contract check in release verification. Emitting the enums from Go would remove most of the narrowing. The checks cover dashboard-consumed operations, including the web upload's create, chunk, status and publish calls. Existing backend concurrency/resource-exhaustion behavior, full shutdown/maintenance coordination, and a comprehensive production security review remain separate work.
