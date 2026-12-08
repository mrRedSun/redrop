// Deterministic checks of the built security-core output, run by npm run
// build after check-share.mjs: the encrypted entry loads nothing lazily, and
// each classic security script (scripts/build-security.ts) is one
// self-contained classic script that a browser can run at its stable URL.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { gzipSync } from 'node:zlib'
import { BUDGET, closure, dist, manifest } from './share-build.mjs'

// The guard must never sit behind a lazy import.
const encrypted = manifest.entries.encrypted
assert.ok(encrypted, 'the encrypted entry is built')
assert.deepEqual(closure(encrypted, true), closure(encrypted, false), 'the encrypted entry loads nothing lazily')

// Text no security script may contain: module syntax, remote code, the
// dashboard API, source maps or eval-dependent code.
const FORBIDDEN = /sourceMappingURL|https?:\/\/|\/api\/v1|node_modules|\beval\(|new Function\(|importScripts\(/
const sizes = []
for (const name of ['e2e-sw.js', 'e2e-intake.js', 'e2e-helper.js']) {
  const body = await readFile(new URL('security/' + name, dist), 'utf8')
  assert.doesNotMatch(body, FORBIDDEN, name)
  // vm.Script parses a classic script: an import or export statement fails.
  assert.doesNotThrow(() => new vm.Script(body, { filename: name }), `${name} is not a classic script`)
  const gzip = gzipSync(body, { level: 9 }).length
  assert.ok(gzip <= BUDGET.script, `${name} is ${gzip} gzip bytes, over ${BUDGET.script}`)
  sizes.push(`${name} ${gzip}`)
}
console.log(`Security scripts, gzip bytes: ${sizes.join(', ')}.`)
