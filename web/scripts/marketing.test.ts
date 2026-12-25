// Entry for the unit runner (scripts/run.mjs): the landing page's tests
// (web/marketing), loaded with JSX, as the dashboard component tests are.
import { fileURLToPath } from 'node:url'
import { createJiti } from 'jiti'

const jsx = createJiti(import.meta.url, { alias: { '@': fileURLToPath(new URL('../apps/dashboard/src', import.meta.url)) }, jsx: { runtime: 'automatic' } })
await jsx.import('../apps/marketing/src/marketing.test.tsx')
