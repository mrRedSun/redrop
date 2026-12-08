import { createJiti } from 'jiti'
import { fileURLToPath } from 'node:url'

const entries = {
  browser: ['./browser.mjs'],
  viewer: ['./viewer-browser.mjs'],
  browse: ['./browse-browser.mjs'],
  test: ['./share.test.ts', './unit.test.ts', './share-viewer.test.ts', './e2e-crypto.test.ts', './e2e-worker.test.ts', './viewer-e2e.test.ts', './e2e-intake.test.ts', './report-e2e.test.ts', './share-preview.test.ts', './share-browse.test.ts'],
  contract: ['./contract-check.ts'],
}[process.argv[2]]
if (!entries) throw new Error('Choose test, browser, viewer, browse or contract')

const jiti = createJiti(import.meta.url, {
  alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) },
})
for (const entry of entries) await jiti.import(entry)
