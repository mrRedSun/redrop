# `@redrop/security-core`

Owns the end-to-end encryption browser runtime: WebCrypto decryption, key parsing/storage, manifest resolution, navigation guard (`boot.ts`, `guard.ts`), decrypting service worker, app-origin intake, and intake helper.

## Dependencies
- **Allowed:** strictly self-contained static imports within `src/` (`./*.ts` only, plus generated `page-tokens.gen.ts`).
- **Forbidden:** ALL external imports, parent paths (`../*`), `@redrop/*` packages, npm packages, and dynamic `import()` (enforced by `.oxlintrc.json`, `scripts/build-security.ts`, `scripts/check-security.mjs`, and `scripts/security-boundary.test.ts`).

## Verify (from `web/`)
```sh
npm run typecheck -w @redrop/security-core
npm test -w @redrop/security-core
```
Classic IIFE scripts (`e2e-sw.js`, `e2e-intake.js`, `e2e-helper.js`) build via `npm run build:share` to `../internal/content/ui/dist/security/`.
