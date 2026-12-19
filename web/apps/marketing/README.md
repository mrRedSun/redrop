# `@redrop/marketing`

Owns the content-apex landing page (`src/entry.ts`, `REDROP_MARKETING_PAGE`): a small eager entry (theme toggle, copy buttons, hero info panel) plus lazy React islands rendering fixture-backed artifact views and an embedded review tour.

## Dependencies
- **Allowed:** `@redrop/design`, `@redrop/ui`, `@redrop/artifact-views`, `@redrop/review`, `@redrop/render-workers`, and the public `@redrop/share/{panel,theme,styles/panel.css}` surface; React and Radix Tabs.
- **Forbidden:** `apps/dashboard`, `@redrop/security-core`, `react-router`, `effect`, `@effect/*`, and preview parsers (`highlight.js`, `markdown-it`) (enforced by `.oxlintrc.json` and `scripts/share-graph.ts`). Every bundled `.tsx` must be listed in `src/marketing.css` `@source` lines.

## Verify & Build (from `web/`)
```sh
npm run typecheck -w @redrop/marketing
npm test -w @redrop/marketing
npm run build:share && npm run check:share   # -> ../internal/content/ui/dist/
```
