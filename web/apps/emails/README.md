# `@redrop/emails`

Owns the React Email templates (`invite`, `alert`, `test`, `layout`) compiled ahead of time by `scripts/gen-emails.mjs` into Go `html/template` files under `../internal/mail/templates/`.

## Dependencies
- **Allowed:** `@redrop/design` (`email-tokens`), React, `react-email`.
- **Forbidden:** `apps/dashboard`, `effect`, `react-router`, or share runtime modules.

## Verify & Generate (from `web/`)
```sh
npm run typecheck -w @redrop/emails
npm test -w @redrop/emails
XDG_CONFIG_HOME=/tmp npm run gen:emails   # -> ../internal/mail/templates/
```
