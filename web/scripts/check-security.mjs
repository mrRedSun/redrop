// Deterministic checks of the built security-core output, run by npm run
// build after check-share.mjs: the encrypted entry loads nothing lazily, and
// each classic security script (scripts/build-security.ts) is one
// self-contained classic script that a browser can run at its stable URL.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { gzipSync } from 'node:zlib'
import { SECURITY_SCRIPTS } from '../share/contract.gen.ts'
import { BUDGET, closure, dist, manifest } from './share-build.mjs'

// The guard must never sit behind a lazy import.
const encrypted = manifest.entries.encrypted
assert.ok(encrypted, 'the encrypted entry is built')
assert.deepEqual(closure(encrypted, true), closure(encrypted, false), 'the encrypted entry loads nothing lazily')

// The guard's chunk is the entry's first import and imports nothing, so ES
// module evaluation runs it before every other chunk the entry loads (the
// panel's among them): no shared chunk can run code before the guard exists.
const guardChunks = Object.keys(manifest.assets).filter(file => /^assets\/guard-[^/]+\.js$/.test(file))
assert.equal(guardChunks.length, 1, 'one guard chunk')
assert.deepEqual(manifest.assets[guardChunks[0]].imports, [], 'the guard chunk imports nothing')
assert.equal(manifest.assets[encrypted].imports[0], guardChunks[0], 'the guard chunk is the manifest\'s first import of the encrypted entry')
const entrySource = await readFile(new URL(encrypted, dist), 'utf8')
const firstImport = /^\s*import\s*(?:[^'"]*?from\s*)?["']\.\/([^"']+)["']/.exec(entrySource)
assert.equal(firstImport && 'assets/' + firstImport[1], guardChunks[0], 'the encrypted entry\'s first statement imports the guard chunk')
// The encrypted code browser installs the same guard chunk first. Its one
// lazy chunk, the Markdown sanitizer, loads after the guard is armed.
const encryptedBrowse = manifest.entries['encrypted-browse']
assert.ok(encryptedBrowse, 'the encrypted code browser entry is built')
assert.equal(manifest.assets[encryptedBrowse].imports[0], guardChunks[0], 'the guard chunk is the encrypted code browser\'s first import')
const browseSource = await readFile(new URL(encryptedBrowse, dist), 'utf8')
const browseFirst = /^\s*import\s*(?:[^'"]*?from\s*)?["']\.\/([^"']+)["']/.exec(browseSource)
assert.equal(browseFirst && 'assets/' + browseFirst[1], guardChunks[0], 'the encrypted code browser\'s first statement imports the guard chunk')
const guardSource = await readFile(new URL(guardChunks[0], dist), 'utf8')
assert.match(guardSource, /navigate/, 'the guard chunk installs the navigate listener')
assert.doesNotMatch(guardSource, /\bimport\b/, 'the guard chunk loads no other module')

// Text no security script may contain: module syntax, remote code, the
// dashboard API, source maps or eval-dependent code.
const FORBIDDEN = /sourceMappingURL|https?:\/\/|\/api\/v1|node_modules|\beval\(|new Function\(|importScripts\(/
const sizes = []
for (const name of Object.values(SECURITY_SCRIPTS)) {
  const body = await readFile(new URL('security/' + name, dist), 'utf8')
  assert.doesNotMatch(body, FORBIDDEN, name)
  // vm.Script parses a classic script: an import or export statement fails.
  assert.doesNotThrow(() => new vm.Script(body, { filename: name }), `${name} is not a classic script`)
  const gzip = gzipSync(body, { level: 9 }).length
  assert.ok(gzip <= BUDGET.script, `${name} is ${gzip} gzip bytes, over ${BUDGET.script}`)
  sizes.push(`${name} ${gzip}`)
}
console.log(`Security scripts, gzip bytes: ${sizes.join(', ')}.`)
