# `@redrop/dashboard`

Owns the embedded owner/admin React SPA: Effect v4 HTTP services (`src/api/`), feature schemas/endpoints/atoms/pages (`src/features/`), web chunked upload engine, wire Schemas generated from `web/openapi.json` (`src/lib/openapi.gen.ts`), and routing (`src/app/`).

## Dependencies
- **Allowed:** `@redrop/design`, `@redrop/ui`, `@redrop/artifact-views`, React, `react-router`, Effect v4, `@effect/platform-browser`, `@effect/atom-react`, React Hook Form.
- **Forbidden:** direct HTTP/fetch in `.tsx` UI components or `src/components/` (only `src/features/*/endpoints.ts` talk HTTP via `RedropApi`, enforced by `.oxlintrc.json`).

## Tests
Unit tests sit next to the code they cover (`src/**/*.test.ts`, shared fixtures in `test-support.ts`); `npm test -w @redrop/dashboard` runs all of them. They run under Node and typecheck with `web/tsconfig.scripts.json`, so app code keeps browser-only types.

## Verify & Build (from `web/`)
```sh
npm run typecheck -w @redrop/dashboard
npm test -w @redrop/dashboard
npm run build:dashboard && npm run check:dashboard   # -> ../internal/webui/dist/
```
