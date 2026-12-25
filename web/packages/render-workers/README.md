# `@redrop/render-workers`

Owns the syntax-highlighting and Markdown rendering worker modules (`code/`, `markdown/`), worker job/host protocols (`preview/`), and shared zero-React browser utilities (`lifecycle.ts`, `codec.ts`, `routes.ts`, `url-safety.ts`, `test-dom.ts`) consumed by `@redrop/share`, `@redrop/review`, and `@redrop/marketing`.

## Dependencies
- **Allowed:** `@redrop/design`, `highlight.js`, `markdown-it`, `dompurify` (and `jsdom` in `test-dom.ts`/tests only).
- **Forbidden:** React, Tailwind, Effect, `@redrop/ui`, `@redrop/security-core`, `@redrop/review`, or any `apps/*` workspace (enforced by `.oxlintrc.json` and `scripts/share-graph.ts`).

## Verify (from `web/`)
```sh
npm run typecheck -w @redrop/render-workers
npm test -w @redrop/render-workers
```
Worker entries (`highlight-worker.ts`, `markdown-worker.ts`) build via `npm run build:share` into `../internal/content/ui/dist/`.
