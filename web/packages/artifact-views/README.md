# `@redrop/artifact-views`

Owns the presentational, transport-free React artifact views (`artifact-table`, `version-list`, `feedback-thread`, `status-badge`, `e2e`), their pure display model (`model.ts`), and `formatBytes` (`format.ts`, tested against `packages/design/specs/byte-format.json`). Shared by `@redrop/dashboard` and `@redrop/marketing`.

## Dependencies
- **Allowed:** `@redrop/ui`, React, `lucide-react`.
- **Forbidden:** `apps/dashboard`, `apps/*`, `react-router`, `effect`, or `@effect/*` (enforced by `.oxlintrc.json`).

## Verify (from `web/`)
```sh
npm run typecheck -w @redrop/artifact-views
npm test -w @redrop/artifact-views
```
