// Deterministic checks of the built share output, run by npm run build.
// Sizes are gzip bytes of each entry's full cold closure, lazy chunks
// included, so they bound what one artifact origin loads for one page kind;
// the browser gates measure the actual transfers.
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { ENTRIES, WORKERS } from '@redrop/design/contract'
import { BUDGET, closure, dist, lazyFiles, manifest, workerClosure } from './share-build.mjs'
import { CLASSIC_FORBIDDEN, FORBIDDEN_STYLE, lazyStyles, stylesOf } from './share-rules.ts'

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
// Text only the React pages' own chunks (review and marketing) may hold,
// never fetched: React's minified-error link and its react-dom version
// check, and the XML namespaces React DOM sets on SVG and MathML elements.
// Chunks any other entry or worker loads keep the full check.
const REACT_INERT = new RegExp([
  String.raw`https://react\.dev/errors/`,
  String.raw`\breact-dom\b`,
  String.raw`http://www\.w3\.org/(?:1999/xlink|XML/1998/namespace)`,
].join('|'), 'g')
// Tailwind's license banner, kept for attribution: the one remote URL in
// each React page's stylesheet, inside a comment.
const TAILWIND_BANNER = /^\/\*! tailwindcss v[0-9.]+ \| MIT License \| https:\/\/tailwindcss\.com \*\/\n/

assert.equal(manifest.version, 3)
assert.deepEqual(Object.keys(manifest.entries).sort(), [...ENTRIES].sort(), 'the entries Go selects by page kind')
assert.deepEqual(Object.keys(manifest.workers).sort(), [...WORKERS].sort(), 'the code browser workers')

const built = (await readdir(new URL('assets/', dist))).map(name => 'assets/' + name).sort()
assert.deepEqual(built, Object.keys(manifest.assets).sort(), 'unlisted or stale build files')

// The React pages' own chunks: those no other entry or worker loads.
const REACT_PAGES = new Set(['review', 'marketing'])
const loadedBy = names => new Set(Object.entries(manifest.entries).filter(([name]) => names(name)).flatMap(([, entry]) => [...closure(entry, true)]))
const elsewhere = new Set([
  ...loadedBy(name => !REACT_PAGES.has(name)),
  ...Object.values(manifest.workers).flatMap(worker => [...workerClosure(worker, true)]),
])
const reactOnly = new Set([...loadedBy(name => REACT_PAGES.has(name))].filter(file => !elsewhere.has(file)))

const gzip = {}
const raw = {}
for (const [file, record] of Object.entries(manifest.assets)) {
  assert.ok(['script', 'style', 'worker', 'font'].includes(record.type), `unexpected ${record.type} ${file}`)
  const body = await readFile(new URL(file, dist))
  raw[file] = body.length
  gzip[file] = gzipSync(body, { level: 9 }).length
  if (record.type === 'font') {
    assert.equal(body.subarray(0, 4).toString('latin1'), 'wOF2', `${file} is not woff2`)
    continue
  }
  const text = body.toString('utf8')
  if (record.type !== 'style') {
    const code = text.replace(INERT_URLS, '')
    assert.doesNotMatch(reactOnly.has(file) ? code.replace(REACT_INERT, '') : code, FORBIDDEN, file)
  }
  if (record.type === 'style') assert.doesNotMatch(reactOnly.has(file) ? text.replace(TAILWIND_BANNER, '') : text, FORBIDDEN_STYLE, file)
}

const total = (files, type) => [...files].filter(f => manifest.assets[f].type === type).reduce((sum, f) => sum + gzip[f], 0)

const scripts = files => [...files].filter(f => ['script', 'worker'].includes(manifest.assets[f].type)).reduce((sum, f) => sum + gzip[f], 0)
const workerFiles = Object.values(manifest.workers)

// The two code browsers, plaintext and encrypted, start the preview workers,
// and so does the review page (guide Markdown and highlighted excerpts).
const BROWSERS = new Set(['browse', 'encrypted-browse'])
const WORKER_PAGES = new Set([...BROWSERS, 'review'])
const report = []
for (const [name, entry] of Object.entries(manifest.entries)) {
  const eager = closure(entry, false)
  const all = closure(entry, true)
  const sizes = { js: total(eager, 'script'), css: total(eager, 'style'), lazy: total(all, 'script') - total(eager, 'script') }
  // A code browser's lazy chunk is its Markdown sanitizer, under the Markdown
  // budget below; the two React pages have budgets of their own.
  const scriptBudget = name === 'review' ? BUDGET.reviewScript : name === 'marketing' ? BUDGET.marketingScript : BUDGET.script
  const lazyBudget = name === 'review' ? BUDGET.reviewLazy : name === 'marketing' ? BUDGET.marketingLazy : BROWSERS.has(name) ? BUDGET.markdown : BUDGET.media
  const styleBudget = name === 'marketing' ? BUDGET.marketingStyle : BUDGET.style
  assert.ok(sizes.js <= scriptBudget, `${name} startup JS ${sizes.js} exceeds ${scriptBudget} gzip bytes`)
  assert.ok(sizes.css <= styleBudget, `${name} CSS ${sizes.css} exceeds ${styleBudget} gzip bytes`)
  assert.ok(sizes.lazy <= lazyBudget, `${name} lazy JS ${sizes.lazy} exceeds ${lazyBudget} gzip bytes`)
  report.push(`${name}: JS ${sizes.js}, CSS ${sizes.css}, lazy ${sizes.lazy}`)
  // Only the code browsers start workers; no page loads a worker as a script.
  assert.deepEqual(manifest.assets[entry].workers, WORKER_PAGES.has(name) ? [manifest.workers.highlight, manifest.workers.markdown] : [], `${name} workers`)
  for (const worker of workerFiles) assert.equal(all.has(worker), false, `${name} loads worker ${worker} as a script`)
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
const sanitizer = lazyFiles(manifest.entries.browse)
const markdownTotal = scripts(markdownWorker) + scripts(sanitizer)
assert.ok(markdownTotal <= BUDGET.markdown, `Markdown parser and sanitizer ${markdownTotal} exceed ${BUDGET.markdown} gzip bytes`)
// The marketing page renders guide Markdown from generated replies: it may
// load the sanitizer (render-client), checked separately below, but never
// a parser, a grammar or a worker.
const pageOnly = new Set(ENTRIES.filter(name => !WORKER_PAGES.has(name) && name !== 'marketing').flatMap(name => [...closure(manifest.entries[name], true)]))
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
// Nor does the marketing page load a chunk only the workers load: the
// parsers and grammars live there (share-graph.ts also refuses them in any
// marketing chunk, by module).
const marketingAll = closure(manifest.entries.marketing, true)
const otherPages = loadedBy(name => name !== 'marketing')
for (const file of marketingAll) {
  const workerOnly = (highlightAll.has(file) || markdownWorker.has(file)) && !otherPages.has(file)
  assert.equal(workerOnly || workerFiles.includes(file), false, `marketing loads worker code ${file}`)
}
// The review page inherits nothing the marketing page alone loads.
const marketingOnly = new Set([...marketingAll].filter(file => !otherPages.has(file)))
for (const file of closure(manifest.entries.review, true)) assert.equal(marketingOnly.has(file), false, `review loads marketing chunk ${file}`)
report.push(`highlight worker ${highlightCore} (grammars ${Math.min(...grammars.map(g => gzip[g]))}-${Math.max(...grammars.map(g => gzip[g]))} each), Markdown worker and sanitizer ${markdownTotal}`)
// Fonts belong to the review page and the marketing page only, emitted once
// each: both pages name Doc Sans (roman and italic) and Doc Mono (renamed
// Latin subsets of IBM Plex), sharing the same 3 woff2 assets in the build.
// Both keep their font weight under the raw-woff2 budget.
const docFonts = ['assets/doc-mono-latin-400-normal', 'assets/doc-sans-latin-400-italic', 'assets/doc-sans-latin-wght-normal']
const FONTS = {
  review: docFonts,
  marketing: docFonts,
}
const fonts = Object.keys(manifest.assets).filter(file => manifest.assets[file].type === 'font').sort()
const fontName = file => file.replace(/-[A-Za-z0-9_-]{8}\.woff2$/, '')
assert.deepEqual(fonts.map(fontName), [...new Set(Object.values(FONTS).flat())].sort(), 'the share build fonts')
for (const [name, expected] of Object.entries(FONTS)) {
  const [style] = styles(closure(manifest.entries[name], false))
  assert.deepEqual(manifest.assets[style].fonts.map(fontName).sort(), expected, `the ${name} stylesheet's fonts`)
}
for (const name of ENTRIES.filter(name => !(name in FONTS))) {
  for (const file of closure(manifest.entries[name], true)) assert.notEqual(manifest.assets[file].type, 'font', `${name} loads font ${file}`)
}
for (const name of Object.keys(FONTS)) {
  const style = styles(closure(manifest.entries[name], false))[0]
  const fontBytes = manifest.assets[style].fonts.reduce((sum, f) => sum + raw[f], 0)
  assert.ok(fontBytes <= BUDGET.reviewFonts, `${name} fonts ${fontBytes} exceed ${BUDGET.reviewFonts} bytes`)
}
const reviewStyle = styles(closure(manifest.entries.review, false))[0]
const fontBytes = manifest.assets[reviewStyle].fonts.reduce((sum, f) => sum + raw[f], 0)
report.push(`doc fonts ${fontBytes} (raw woff2)`)
// The React pages' shared libraries are named chunks (vite.share.config.ts),
// each present once and loaded only by review and marketing.
for (const name of ['react-vendor', 'ui-vendor']) {
  const files = Object.keys(manifest.assets).filter(file => file.startsWith(`assets/${name}-`))
  assert.equal(files.length, 1, `one ${name} chunk`)
  for (const entry of ENTRIES.filter(entry => !REACT_PAGES.has(entry))) assert.equal(closure(manifest.entries[entry], true).has(files[0]), false, `${entry} loads ${name}`)
}
// The media player is file-page only: no other entry can load it.
const media = Object.keys(manifest.assets).filter(file => /^assets\/media-/.test(file))
assert.equal(media.length, 1, 'one lazy media chunk')
for (const name of ENTRIES.filter(name => name !== 'file')) assert.equal(closure(manifest.entries[name], true).has(media[0]), false, `${name} loads the media player`)
assert.equal(closure(manifest.entries.file, false).has(media[0]), false, 'the media player is lazy')
console.log(`Share gzip bytes per entry (budget JS ${BUDGET.script}, review ${BUDGET.reviewScript}, marketing ${BUDGET.marketingScript} + lazy ${BUDGET.marketingLazy}, CSS ${BUDGET.style} (marketing ${BUDGET.marketingStyle}), media ${BUDGET.media}): ${report.join('; ')}.`)
