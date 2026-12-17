// A size budget for the dashboard's main chunk, the script index.html starts.
// Everything else the dashboard loads is a lazy route chunk or a font. The
// number is gzip bytes (level 9), the same measure check-share.mjs uses for
// the share build, so the two budgets read alike. Run by npm run build.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'

/** Gzip bytes the main chunk may take: today's ~228 KiB plus headroom for a dependency bump. */
export const DASHBOARD_BUDGET = 250 * 1024

const dist = new URL('../../internal/webui/dist/', import.meta.url)
const html = await readFile(new URL('index.html', dist), 'utf8')
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="\/([^"]+)"/g)].map(match => match[1])
assert.equal(scripts.length, 1, `index.html should start exactly one script, found ${scripts.length}`)
const main = await readFile(new URL(scripts[0], dist))
const size = gzipSync(main, { level: 9 }).length
assert.ok(size <= DASHBOARD_BUDGET, `dashboard main chunk ${scripts[0]} is ${size} gzip bytes, over the budget of ${DASHBOARD_BUDGET}`)
console.log(`Dashboard main chunk ${scripts[0]}: ${size} gzip bytes of ${DASHBOARD_BUDGET} (${((size / DASHBOARD_BUDGET) * 100).toFixed(1)}%).`)
