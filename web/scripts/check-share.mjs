// Deterministic checks of the built share output, run by npm run build.
// Sizes are gzip bytes of each entry's full cold closure, lazy chunks
// included, so they bound what one artifact origin loads for one page kind;
// the browser gates measure the actual transfers.
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { BUDGET, closure, dist, manifest, workerClosure } from './share-build.mjs'

// Text no share script may contain: remote code, the dashboard API, bundled
// packages, source maps or eval-dependent code.
const FORBIDDEN = /sourceMappingURL|https?:\/\/|\/api\/v1|node_modules|react-dom|unsafe-eval/
// URL text that is never fetched: XML namespace identifiers (createElementNS,
// DOMPurify), highlight.js's console warnings, and markdown-it's
// normalization of a link without a scheme (linkify is off). Every other
// URL in a script fails the check.
const INERT_URLS = new RegExp([
  String.raw`http://www\.w3\.org/(?:2000/svg|1999/xhtml|1998/Math/MathML)`,
  String.raw`https://github\.com/highlightjs/highlight\.js/(?:issues/2277|wiki/security)`,
  String.raw`http://\$\{[a-z]\.?[a-z]*\}`,
].join('|'), 'g')

assert.equal(manifest.version, 2)
assert.deepEqual(Object.keys(manifest.entries).sort(), ['browse', 'file', 'frame', 'page'], 'the entries Go selects by page kind')
assert.deepEqual(Object.keys(manifest.workers).sort(), ['highlight', 'markdown'], 'the code browser workers')

const built = (await readdir(new URL('assets/', dist))).map(name => 'assets/' + name).sort()
assert.deepEqual(built, Object.keys(manifest.assets).sort(), 'unlisted or stale build files')

const gzip = {}
for (const [file, record] of Object.entries(manifest.assets)) {
  assert.ok(['script', 'style', 'worker'].includes(record.type), `unexpected ${record.type} ${file}`)
  const body = await readFile(new URL(file, dist))
  gzip[file] = gzipSync(body, { level: 9 }).length
  if (record.type !== 'style') assert.doesNotMatch(body.toString('utf8').replace(INERT_URLS, ''), FORBIDDEN, file)
}

const total = (files, type) => [...files].filter(f => manifest.assets[f].type === type).reduce((sum, f) => sum + gzip[f], 0)

const scripts = files => [...files].filter(f => manifest.assets[f].type !== 'style').reduce((sum, f) => sum + gzip[f], 0)
const workerFiles = Object.values(manifest.workers)

const report = []
for (const [name, entry] of Object.entries(manifest.entries)) {
  const eager = closure(entry, false)
  const all = closure(entry, true)
  const sizes = { js: total(eager, 'script'), css: total(eager, 'style'), lazy: total(all, 'script') - total(eager, 'script') }
  // The code browser's lazy chunk is its Markdown sanitizer, under the Markdown budget below.
  const lazyBudget = name === 'browse' ? BUDGET.markdown : BUDGET.media
  assert.ok(sizes.js <= BUDGET.script, `${name} startup JS ${sizes.js} exceeds ${BUDGET.script} gzip bytes`)
  assert.ok(sizes.css <= BUDGET.style, `${name} CSS ${sizes.css} exceeds ${BUDGET.style} gzip bytes`)
  assert.ok(sizes.lazy <= lazyBudget, `${name} lazy JS ${sizes.lazy} exceeds ${lazyBudget} gzip bytes`)
  report.push(`${name}: JS ${sizes.js}, CSS ${sizes.css}, lazy ${sizes.lazy}`)
  // Only the code browser starts workers; no page loads a worker as a script.
  assert.deepEqual(manifest.assets[entry].workers, name === 'browse' ? [manifest.workers.highlight, manifest.workers.markdown] : [], `${name} workers`)
  for (const worker of workerFiles) assert.equal(all.has(worker), false, `${name} loads worker ${worker} as a script`)
}

// The workers: no stylesheets, no page code (panel, feedback, media), and
// their own budgets. Grammar chunks are what the highlighter loads lazily.
const highlightEager = workerClosure(manifest.workers.highlight, false)
const highlightAll = workerClosure(manifest.workers.highlight, true)
const grammars = [...highlightAll].filter(f => !highlightEager.has(f))
assert.ok(grammars.length >= 11, 'one lazy chunk per grammar')
for (const grammar of grammars) {
  assert.ok(gzip[grammar] <= BUDGET.grammar, `grammar ${grammar} ${gzip[grammar]} exceeds ${BUDGET.grammar} gzip bytes`)
}
const highlightCore = scripts(highlightEager)
assert.ok(highlightCore <= BUDGET.highlight, `highlight worker ${highlightCore} exceeds ${BUDGET.highlight} gzip bytes`)
const markdownWorker = workerClosure(manifest.workers.markdown, true)
const sanitizer = [...closure(manifest.entries.browse, true)].filter(f => !closure(manifest.entries.browse, false).has(f))
const markdownTotal = scripts(markdownWorker) + scripts(sanitizer)
assert.ok(markdownTotal <= BUDGET.markdown, `Markdown parser and sanitizer ${markdownTotal} exceed ${BUDGET.markdown} gzip bytes`)
const pageOnly = new Set(['file', 'frame', 'page'].flatMap(name => [...closure(manifest.entries[name], true)]))
for (const worker of workerFiles) {
  for (const file of workerClosure(worker, true)) {
    assert.equal(manifest.assets[file].css.length, 0, `${file} in a worker imports CSS`)
    assert.doesNotMatch(file, /^assets\/(panel|media|frame|file|page)-/, `worker ${worker} loads page code ${file}`)
  }
}
// Highlighting and Markdown code never reach the other pages.
for (const file of [...highlightAll, ...markdownWorker, ...sanitizer]) {
  if (/^assets\/(highlight-worker|markdown-worker|render-client)-/.test(file) || grammars.includes(file)) {
    assert.equal(pageOnly.has(file), false, `${file} is loaded by an ordinary viewer page`)
  }
}
report.push(`highlight worker ${highlightCore} (grammars ${Math.min(...grammars.map(g => gzip[g]))}-${Math.max(...grammars.map(g => gzip[g]))} each), Markdown worker and sanitizer ${markdownTotal}`)
// The media player is file-page only: no other entry can load it.
const media = Object.keys(manifest.assets).filter(file => /^assets\/media-/.test(file))
assert.equal(media.length, 1, 'one lazy media chunk')
for (const name of ['page', 'frame', 'browse']) assert.equal(closure(manifest.entries[name], true).has(media[0]), false, `${name} loads the media player`)
assert.equal(closure(manifest.entries.file, false).has(media[0]), false, 'the media player is lazy')
console.log(`Share gzip bytes per entry (budget JS ${BUDGET.script}, CSS ${BUDGET.style}, media ${BUDGET.media}): ${report.join('; ')}.`)
