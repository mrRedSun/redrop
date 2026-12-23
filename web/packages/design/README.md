# `@redrop/design`

Owns the single-source design specs (`specs/*.json`) and their generated TypeScript/CSS contracts (`tokens.css`, `theme.gen.css`, `email-tokens.ts`, `contract.gen.ts`, `icons.gen.ts`, `file-types.gen.ts`, `preview-policy.gen.ts`, `review-limits.gen.ts`) plus `icons.ts`, `icon-element.ts`, and `file-types.ts`.

## Dependencies
- **Allowed:** none (zero workspace dependencies, zero runtime npm dependencies).
- **Forbidden:** any `@redrop/*` workspace, React, Effect, Tailwind, or preview parsers (enforced by `.oxlintrc.json`).

## Verify (from `web/`)
```sh
npm run typecheck -w @redrop/design
npm test -w @redrop/design
npm run check:generated
```
