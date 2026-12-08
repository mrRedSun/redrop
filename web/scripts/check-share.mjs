// Deterministic checks of the built share output, run by npm run build.
// Sizes cover the full cold closure, lazy chunks included, so they are an
// upper bound on what one artifact origin loads; the browser gate measures
// the actual transfers.
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { BUDGET, dist, manifest } from './share-build.mjs'

// Text no share script may contain: remote code, the dashboard API, bundled
// packages, source maps or eval-dependent code.
const FORBIDDEN = /sourceMappingURL|https?:\/\/|\/api\/v1|node_modules|react-dom|unsafe-eval/

assert.equal(manifest.version, 1)
assert.deepEqual(Object.keys(manifest.entries), ['page'], 'phase 2 builds only the page entry')

const built = (await readdir(new URL('assets/', dist))).map(name => 'assets/' + name).sort()
assert.deepEqual(built, Object.keys(manifest.assets).sort(), 'unlisted or stale build files')

const totals = { script: 0, style: 0, worker: 0 }
for (const [file, record] of Object.entries(manifest.assets)) {
  assert.ok(Object.hasOwn(totals, record.type), `unknown type ${record.type}`)
  const body = await readFile(new URL(file, dist))
  totals[record.type] += gzipSync(body, { level: 9 }).length
  if (record.type === 'script') assert.doesNotMatch(body.toString('utf8'), FORBIDDEN, file)
}
assert.ok(totals.script <= BUDGET.script, `share JS ${totals.script} exceeds ${BUDGET.script} gzip bytes`)
assert.ok(totals.style <= BUDGET.style, `share CSS ${totals.style} exceeds ${BUDGET.style} gzip bytes`)
assert.equal(totals.worker, 0, 'no worker is built yet')
console.log(`Share cold closure, gzip bytes: JS ${totals.script}/${BUDGET.script}; CSS ${totals.style}/${BUDGET.style}.`)
