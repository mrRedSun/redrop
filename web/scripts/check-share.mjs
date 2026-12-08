// Deterministic checks of the built share output, run by npm run build.
// Sizes are gzip bytes of each entry's full cold closure, lazy chunks
// included, so they bound what one artifact origin loads for one page kind;
// the browser gates measure the actual transfers.
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { BUDGET, closure, dist, manifest } from './share-build.mjs'
import { CLASSIC_FORBIDDEN, FORBIDDEN_STYLE, lazyStyles, stylesOf } from './share-rules.ts'

// Text no share script may contain: remote code, the dashboard API, bundled
// packages, source maps or eval-dependent code.
const FORBIDDEN = /sourceMappingURL|https?:\/\/|\/api\/v1|node_modules|react-dom|unsafe-eval/
// The SVG namespace is an identifier for createElementNS, never fetched.
const SVG_NAMESPACE = /"http:\/\/www\.w3\.org\/2000\/svg"|`http:\/\/www\.w3\.org\/2000\/svg`/g

assert.equal(manifest.version, 1)
assert.deepEqual(Object.keys(manifest.entries).sort(), ['encrypted', 'file', 'frame', 'gate', 'page'], 'the entries Go selects by page kind')

const built = (await readdir(new URL('assets/', dist))).map(name => 'assets/' + name).sort()
assert.deepEqual(built, Object.keys(manifest.assets).sort(), 'unlisted or stale build files')

const gzip = {}
for (const [file, record] of Object.entries(manifest.assets)) {
  assert.ok(['script', 'style'].includes(record.type), `unexpected ${record.type} ${file}: no worker is built yet`)
  const body = await readFile(new URL(file, dist))
  gzip[file] = gzipSync(body, { level: 9 }).length
  if (record.type === 'script') assert.doesNotMatch(body.toString('utf8').replace(SVG_NAMESPACE, ''), FORBIDDEN, file)
  if (record.type === 'style') assert.doesNotMatch(body.toString('utf8'), FORBIDDEN_STYLE, file)
}

const total = (files, type) => [...files].filter(f => manifest.assets[f].type === type).reduce((sum, f) => sum + gzip[f], 0)

const report = []
for (const [name, entry] of Object.entries(manifest.entries)) {
  const eager = closure(entry, false)
  const all = closure(entry, true)
  const sizes = { js: total(eager, 'script'), css: total(eager, 'style'), lazy: total(all, 'script') - total(eager, 'script') }
  assert.ok(sizes.js <= BUDGET.script, `${name} startup JS ${sizes.js} exceeds ${BUDGET.script} gzip bytes`)
  assert.ok(sizes.css <= BUDGET.style, `${name} CSS ${sizes.css} exceeds ${BUDGET.style} gzip bytes`)
  assert.ok(sizes.lazy <= BUDGET.media, `${name} lazy JS ${sizes.lazy} exceeds ${BUDGET.media} gzip bytes`)
  report.push(`${name}: JS ${sizes.js}, CSS ${sizes.css}, lazy ${sizes.lazy}`)
}
const styles = files => stylesOf(manifest, files)
for (const [name, entry] of Object.entries(manifest.entries)) {
  // Every stylesheet loads with its entry, from a tag Go renders.
  assert.deepEqual(lazyStyles(manifest, entry), [], `${name} has CSS on a lazy chunk`)
  // Each page kind has exactly one stylesheet; the app-origin intake page
  // serves the card stylesheet under its own exact path.
  assert.equal(styles(closure(entry, false)).length, 1, `${name} has one stylesheet`)
}
// Both viewer pages, plaintext and encrypted, use the one viewer stylesheet.
assert.deepEqual(styles(closure(manifest.entries.encrypted, false)), styles(closure(manifest.entries.frame, false)), 'the encrypted viewer has the viewer stylesheet')
// The gate loads its own script and the card stylesheet, nothing else: no
// viewer, panel, media or preload code. Go runs it as a classic script
// right after the form, so it must not be a module.
assert.deepEqual([...closure(manifest.entries.gate, true)].sort(), [manifest.entries.gate, ...styles(closure(manifest.entries.page, false))].sort(), 'the gate closure')
assert.doesNotMatch(await readFile(new URL(manifest.entries.gate, dist), 'utf8'), CLASSIC_FORBIDDEN, 'the gate entry runs as a classic script')

// The media player is file-page only: no other entry can load it.
const media = Object.keys(manifest.assets).filter(file => /^assets\/media-/.test(file))
assert.equal(media.length, 1, 'one lazy media chunk')
for (const name of ['page', 'gate', 'frame', 'encrypted']) assert.equal(closure(manifest.entries[name], true).has(media[0]), false, `${name} loads the media player`)
assert.equal(closure(manifest.entries.file, false).has(media[0]), false, 'the media player is lazy')
console.log(`Share gzip bytes per entry (budget JS ${BUDGET.script}, CSS ${BUDGET.style}, media ${BUDGET.media}): ${report.join('; ')}.`)
