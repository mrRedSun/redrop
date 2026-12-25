# `@redrop/share`

Owns the zero-React share frontend entries (`page`, `gate`, `frame`, `file`, `encrypted`, `browse`, `encrypted-browse`, plus classic `e2e-{worker,intake,helper}` entries), viewer chrome (`panel/`, `feedback/`, `frame/`, `gate/`, `live/`, `media/`, `transport/`), plaintext and encrypted code browsers (`browse/`, `e2e-browse/`), and page stylesheets (`styles/`).

## Dependencies
- **Allowed:** `@redrop/design`, `@redrop/security-core`, `@redrop/render-workers`, and `@redrop/ui/recipes.css` (CSS only).
- **Forbidden:** React, Tailwind, Effect, `@redrop/ui` JS/TS, `@redrop/review`, `@redrop/artifact-views`, `apps/dashboard`, `apps/marketing`, or `apps/emails` (enforced by `.oxlintrc.json` and `scripts/share-graph.ts`).

## Verify & Build (from `web/`)
```sh
npm run typecheck -w @redrop/share
npm test -w @redrop/share
npm run build:share && npm run check:share   # -> ../internal/content/ui/dist/
```
