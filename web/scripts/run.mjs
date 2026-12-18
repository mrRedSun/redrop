// Runs the unit tests, the API contract check or one browser harness.
// Unit tests and the contract check import dashboard modules through the
// "@" alias, which jiti resolves. Browser harnesses run like every other
// harness, under plain Node (which strips the types of the .ts modules they
// import), so a harness runs the same from here as on its own.
import { createJiti } from 'jiti'
import { fileURLToPath } from 'node:url'

const harnesses = {
  browser: './browser.mjs',
  viewer: './viewer-browser.mjs',
  pages: './pages-browser.mjs',
  browse: './browse-browser.mjs',
}
const aliased = {
  test: ['./share.test.ts', './unit.test.ts', './share-viewer.test.ts', './security-core.test.ts', './report-e2e.test.ts', './share-preview.test.ts', './share-browse.test.ts', './upload.test.ts', './review.test.ts', './marketing.test.ts', './marketing-fixtures.test.ts', './format.test.ts'],
  contract: ['./contract-check.ts'],
}

const name = process.argv[2]
if (name in harnesses) {
  await import(harnesses[name])
} else if (name in aliased) {
  const jiti = createJiti(import.meta.url, {
    alias: { '@': fileURLToPath(new URL('../apps/dashboard/src', import.meta.url)) },
  })
  for (const entry of aliased[name]) await jiti.import(entry)
} else {
  throw new Error(`Choose one of ${[...Object.keys(aliased), ...Object.keys(harnesses)].join(', ')}`)
}
