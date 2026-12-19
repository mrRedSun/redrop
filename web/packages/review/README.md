# `@redrop/review`

Owns the review guide page (`src/entry.tsx`), contract decoders, diff parser, response state, HTTP transport, React tour UI (`ReviewEmbed`), Doc Sans/Mono woff2 fonts (`styles/`), and standalone demo (`demo/`).

## Dependencies
- **Allowed:** `@redrop/design`, `@redrop/ui`, `@redrop/render-workers`, React, Radix slot/compose-refs, `lucide-react`, `@noble/hashes`.
- **Forbidden:** `apps/share`, `@redrop/security-core`, `apps/dashboard`, `apps/marketing`, `@redrop/artifact-views`, `react-router`, `effect`, or `@effect/*` (enforced by `.oxlintrc.json` and `scripts/share-graph.ts`).

## Verify & Build (from `web/`)
```sh
npm run typecheck -w @redrop/review
npm test -w @redrop/review
npm run build:review-demo   # standalone demo -> web/dist/review-demo/
```
Production `review` entry builds via `npm run build:share` to `../internal/content/ui/dist/`.
