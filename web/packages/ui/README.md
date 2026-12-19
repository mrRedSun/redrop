# `@redrop/ui`

Owns the shared shadcn/ui React primitives (`src/components/ui/`), generic presentational components (`brand-mark`, `data-table`, `empty-state`, `status-badge`, `theme-toggle-button`), hooks, `cn` utility, shared Doc Sans/Mono woff2 fonts (`src/fonts/` and `fonts.css`), and the shared Tailwind v4 base (`tailwind-base.css`) and share CSS recipes (`recipes.css`).

## Dependencies
- **Allowed:** `@redrop/design`, React, Radix UI, `lucide-react`, `class-variance-authority`, `cn`, Tailwind.
- **Forbidden:** `apps/dashboard`, `apps/*`, `react-router`, `effect`, or `@effect/*` (enforced by `.oxlintrc.json`).

## Verify (from `web/`)
```sh
npm run typecheck -w @redrop/ui
npm test -w @redrop/ui
```
