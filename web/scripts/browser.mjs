// Browser gates: node scripts/run.mjs browser BASE OUTPUT. The Go test
// TestThemeBrowser starts BASE on disposable state and runs this. Chromium
// runs the screenshots and share gates; Firefox and WebKit run the share
// gates. REDROP_BROWSERS selects engines, e.g. "chromium".
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, firefox, webkit } from '@playwright/test'
import { launchOptions } from './browser-launch.ts'
import { shareGates } from './share-browser.mjs'
import { screenshots } from './theme-browser.mjs'

const [base, output] = process.argv.slice(3)
assert.match(base ?? '', /^http:\/\/127\.0\.0\.1:\d+$/, 'BASE must be a local fixture server')
assert.ok(output, 'OUTPUT directory is required')
await mkdir(output, { recursive: true })

const engines = { chromium, firefox, webkit }
let summary = []
for (const engine of (process.env.REDROP_BROWSERS || 'chromium,firefox,webkit').split(',')) {
  assert.ok(engines[engine], `unknown browser ${engine}`)
  const browser = await engines[engine].launch(launchOptions(engine))
  try {
    if (engine === 'chromium') summary = await screenshots(browser, base, output)
    await shareGates(browser, base, engine)
  } finally { await browser.close() }
}
await writeFile(path.join(output, 'screenshots.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(`${summary.length} light/dark, JS/no-JS screenshots passed. Output: ${output}`)
