import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { build } from 'vite'
import { launchOptions } from './browser-launch.ts'
import { assertMarketingSources, assertShareGraph, assertShareModules, marketingSources, type GraphChunk } from './share-graph.ts'
import { CLASSIC_FORBIDDEN, FORBIDDEN_STYLE, fontsOf, lazyStyles, type AssetRecord, type Manifest } from './share-rules.ts'
import { toggleTheme } from '@redrop/share/theme'

const root = path.resolve(import.meta.dirname, '..')
test('share theme is origin-local DOM-only state with system fallback', () => {
  const element = { dataset: {} as DOMStringMap }
  toggleTheme(element, true)
  assert.equal(element.dataset.theme, 'light')
  toggleTheme(element, true)
  assert.equal(element.dataset.theme, 'dark')
})

test('resolved import policy allows share/security-core/render-workers/design only', () => {
  assertShareModules([
    path.join(root, 'apps/share/src/entries/page.ts'),
    path.join(root, 'packages/security-core/src/decrypt.ts'),
    path.join(root, 'packages/render-workers/src/lifecycle.ts'),
    path.join(root, 'packages/design/src/tokens.css'),
  ], root)
  for (const file of ['apps/dashboard/src/main.tsx', 'apps/dashboard/src/api/redrop-api.ts', 'node_modules/react/index.js', 'node_modules/effect/dist/index.js', '../outside.ts']) {
    assert.throws(() => assertShareModules([path.join(root, file)], root), /Forbidden share dependency/)
  }
})

test('real bundler graph rejects static, lazy, re-export and transitive dashboard imports', async () => {
  // A virtual fixture is resolved to plausible source filenames. No production
  // source or output is changed, and the bundler really resolves every edge.
  for (const source of [
    'import "../apps/dashboard/src/forbidden.ts"',
    'export * from "../apps/dashboard/src/forbidden.ts"',
    'void import("../apps/dashboard/src/forbidden.ts")',
    'import "./transitive.ts"',
  ]) {
    await assert.rejects(build({
      configFile: false, logLevel: 'silent',
      build: { write: false, minify: false, rollupOptions: { input: path.join(root, 'apps/share/src/fixture.ts') } },
      plugins: [{
        name: 'share-boundary-fixture',
        resolveId(id) {
          if (id.endsWith('/apps/share/src/fixture.ts')) return id
          if (id === './transitive.ts') return path.join(root, 'packages/design/src/transitive.ts')
          if (id === '../apps/dashboard/src/forbidden.ts') return path.join(root, 'apps/dashboard/src/forbidden.ts')
        },
        load(id) {
          if (id.endsWith('/apps/share/src/fixture.ts')) return source
          if (id.endsWith('/packages/design/src/transitive.ts')) return 'import "../apps/dashboard/src/forbidden.ts"'
          if (id.endsWith('/apps/dashboard/src/forbidden.ts')) return 'console.log("forbidden"); export const value = 1'
        },
        generateBundle() { assertShareModules([...this.getModuleIds()], root) },
      }],
    }), /Forbidden share dependency/)
  }
})

const chunk = (fileName: string, more: Partial<GraphChunk> = {}): GraphChunk => ({
  fileName, name: fileName.replace(/^assets\/|-\w+\.js$/g, ''), isEntry: false, imports: [], dynamicImports: [], moduleIds: [], ...more,
})
const at = (file: string) => path.join(root, file)
const REACT = at('node_modules/react/cjs/react.production.js')

test('React and the review source are allowed only in chunks the review entry alone loads', () => {
  const reviewOnly = [
    chunk('assets/review-a.js', { isEntry: true, name: 'review', imports: ['assets/shared-b.js'], dynamicImports: ['assets/finish-c.js'], moduleIds: [at('packages/review/src/entry.tsx'), REACT, at('node_modules/react-dom/client.js'), '\0rolldown/runtime.js'] }),
    chunk('assets/finish-c.js', { moduleIds: [at('packages/review/src/ui/finish/finish-dialog.tsx'), at('node_modules/@noble/hashes/sha2.js'), at('packages/ui/src/components/ui/button.tsx')] }),
    chunk('assets/shared-b.js', { moduleIds: [at('packages/render-workers/src/lifecycle.ts')] }),
    chunk('assets/page-d.js', { isEntry: true, name: 'page', imports: ['assets/shared-b.js'], moduleIds: [at('apps/share/src/entries/page.ts')] }),
  ]
  assertShareGraph(reviewOnly, root)
  const cases: [string, GraphChunk[]][] = [
    // A non-review entry pulling React in, statically or lazily.
    ['page entry', [chunk('assets/page-a.js', { isEntry: true, name: 'page', moduleIds: [at('apps/share/src/entries/page.ts'), REACT] })]],
    ['page lazy chunk', [
      chunk('assets/page-a.js', { isEntry: true, name: 'page', dynamicImports: ['assets/lazy-b.js'], moduleIds: [at('apps/share/src/entries/page.ts')] }),
      chunk('assets/lazy-b.js', { moduleIds: [at('node_modules/effect/dist/Schema.js')] }),
    ]],
    // Review cannot pull in apps/share or security-core internals.
    ['review share app', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('apps/share/src/panel/index.ts')] })]],
    ['review security-core', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('packages/security-core/src/decrypt.ts')] })]],
    // A chunk the review entry shares with another entry or a worker.
    ['shared chunk', [
      chunk('assets/review-a.js', { isEntry: true, name: 'review', imports: ['assets/common-b.js'] }),
      chunk('assets/browse-c.js', { isEntry: true, name: 'browse', imports: ['assets/common-b.js'] }),
      chunk('assets/common-b.js', { moduleIds: [REACT] }),
    ]],
    ['worker', [chunk('assets/markdown-worker-a.js', { isEntry: true, name: 'markdown-worker', moduleIds: [at('node_modules/react-dom/client.js')] })]],
    // Even the review entry keeps the dashboard and the demo out.
    ['review dashboard', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('apps/dashboard/src/api/redrop-api.ts')] })]],
    ['review demo', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('packages/review/demo/demo-transport.ts')] })]],
    ['review package', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('node_modules/react-router/index.js')] })]],
    // Effect stays in the dashboard: the review contract decodes without it.
    ['review Effect', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('packages/review/src/entry.tsx'), at('node_modules/effect/dist/Schema.js')] })]],
    ['review Effect package', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('node_modules/@effect/platform-browser/dist/index.js')] })]],
  ]
  for (const [name, chunks] of cases) assert.throws(() => assertShareGraph(chunks, root), /Forbidden share dependency/, name)
  assert.throws(() => assertShareGraph([chunk('assets/page-a.js', { isEntry: true, name: 'page', moduleIds: ['\0virtual:other'] })], root), /virtual virtual:other/)
})

test('the marketing entry keeps its own allowlist, and a chunk it shares with review passes both', () => {
  const TABLE = at('packages/artifact-views/src/artifact-table.tsx')
  const marketing = (lazy: string[], more: Partial<GraphChunk> = {}) =>
    chunk('assets/marketing-a.js', { isEntry: true, name: 'marketing', dynamicImports: lazy, moduleIds: [at('apps/marketing/src/entry.ts'), at('apps/share/src/panel/index.ts')], ...more })
  assertShareGraph([
    marketing(['assets/islands-b.js']),
    chunk('assets/islands-b.js', { imports: ['assets/tour-c.js'], moduleIds: [at('apps/marketing/src/islands.tsx'), TABLE, at('packages/artifact-views/src/model.ts'), at('packages/ui/src/components/data-table.tsx'), at('node_modules/@radix-ui/react-tabs/dist/index.mjs'), at('packages/review/demo/demo-transport.ts')] }),
    chunk('assets/tour-c.js', { moduleIds: [at('packages/review/src/ui/review-embed.tsx'), REACT, at('packages/review/src/contract/decoder.ts'), at('packages/render-workers/src/markdown/render-client.ts'), at('node_modules/dompurify/dist/purify.es.mjs')] }),
    chunk('assets/review-d.js', { isEntry: true, name: 'review', imports: ['assets/tour-c.js'], moduleIds: [at('packages/review/src/entry.tsx')] }),
  ], root)
  const cases: [string, GraphChunk[]][] = [
    // An artifact-views module in a chunk the review page also loads: review never inherits it.
    ['artifact-views module reaching review', [
      marketing(['assets/islands-b.js']),
      chunk('assets/islands-b.js', { imports: ['assets/shared-c.js'], moduleIds: [at('apps/marketing/src/islands.tsx')] }),
      chunk('assets/shared-c.js', { moduleIds: [REACT, TABLE] }),
      chunk('assets/review-d.js', { isEntry: true, name: 'review', imports: ['assets/shared-c.js'], moduleIds: [at('packages/review/src/entry.tsx')] }),
    ]],
    ['marketing source reaching review', [
      marketing([], { imports: ['assets/shared-c.js'] }),
      chunk('assets/shared-c.js', { moduleIds: [at('apps/marketing/src/fixtures.ts')] }),
      chunk('assets/review-d.js', { isEntry: true, name: 'review', imports: ['assets/shared-c.js'], moduleIds: [at('packages/review/src/entry.tsx')] }),
    ]],
    ['router', [marketing([], { moduleIds: [at('apps/marketing/src/entry.ts'), at('node_modules/react-router/dist/index.mjs')] })]],
    ['atom bindings', [marketing([], { moduleIds: [at('apps/marketing/src/entry.ts'), at('node_modules/@effect/atom-react/dist/index.js')] })]],
    ['Effect', [marketing(['assets/islands-b.js']), chunk('assets/islands-b.js', { moduleIds: [at('apps/marketing/src/islands.tsx'), at('node_modules/effect/dist/Schema.js')] })]],
    ['atoms', [marketing([], { moduleIds: [at('apps/marketing/src/entry.ts'), at('apps/dashboard/src/features/artifacts/atoms.ts')] })]],
    ['HTTP API', [marketing([], { moduleIds: [at('apps/marketing/src/entry.ts'), at('apps/dashboard/src/api/redrop-api.ts')] })]],
    ['other dashboard component', [marketing([], { moduleIds: [at('apps/marketing/src/entry.ts'), at('apps/dashboard/src/features/artifacts/components/link-actions.tsx')] })]],
    // The parsers stay in the workers, even in a chunk marketing shares with one.
    ['parser in a shared chunk', [
      marketing([], { imports: ['assets/shared-c.js'] }),
      chunk('assets/shared-c.js', { moduleIds: [at('node_modules/markdown-it/index.mjs')] }),
      chunk('assets/markdown-worker-e.js', { isEntry: true, name: 'markdown-worker', imports: ['assets/shared-c.js'], moduleIds: [at('packages/render-workers/src/markdown/markdown-worker.ts')] }),
    ]],
    ['highlighter', [marketing([], { moduleIds: [at('apps/marketing/src/entry.ts'), at('node_modules/highlight.js/lib/core.js')] })]],
    // Review's own rule still refuses the marketing additions.
    ['review tabs', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('node_modules/@radix-ui/react-tabs/dist/index.mjs')] })]],
  ]
  for (const [name, chunks] of cases) assert.throws(() => assertShareGraph(chunks, root), /Forbidden share dependency/, name)
})

test('marketing.css must scan every component file the marketing chunks bundle', async () => {
  const css = `@import "tailwindcss" source(none);
@source "./";
@source "../../../packages/review/src/ui";
@source "../../../packages/ui/src/components/ui/button.tsx";
@source not "../../../packages/review";
@import "@redrop/design/tokens.css";
`
  const sources = marketingSources(css, path.join(root, 'apps/marketing/src'))
  assert.deepEqual(sources, ['apps/marketing/src', 'packages/review/src/ui', 'packages/ui/src/components/ui/button.tsx'].map(source => path.join(root, source)))
  const entry = (moduleIds: string[]) => [
    chunk('assets/marketing-a.js', { isEntry: true, name: 'marketing', dynamicImports: ['assets/islands-b.js'], moduleIds: [at('apps/marketing/src/entry.ts')] }),
    chunk('assets/islands-b.js', { moduleIds }),
    // A chunk only another entry loads is not the marketing page's to scan.
    chunk('assets/page-c.js', { isEntry: true, name: 'page', moduleIds: [at('packages/ui/src/components/ui/card.tsx')] }),
  ]
  // Files, directories, and modules that are not components need no entry.
  assertMarketingSources(entry([at('apps/marketing/src/islands.tsx'), at('packages/review/src/ui/review-embed.tsx'), at('packages/ui/src/components/ui/button.tsx'), at('packages/ui/src/lib/utils.ts'), at('node_modules/radix-ui/index.js'), '\0vite/preload-helper.js']), root, sources)
  assert.throws(() => assertMarketingSources(entry([at('packages/ui/src/components/ui/card.tsx')]), root, sources), /packages\/ui\/src\/components\/ui\/card\.tsx/)
  assert.throws(() => assertMarketingSources(entry([at('packages/review/src/page.tsx')]), root, sources), /packages\/review\/src\/page\.tsx/)
  // The real stylesheet parses to a non-trivial list.
  const real = marketingSources(await readFile(path.join(root, 'apps/marketing/src/marketing.css'), 'utf8'), path.join(root, 'apps/marketing/src'))
  assert.ok(real.length > 5 && real.includes(path.join(root, 'packages/ui/src/components/ui/button.tsx')))
})

test('real bundler graph: a non-review entry that imports React fails, the review entry may', async () => {
  const fixture = (pageSource: string) => build({
    configFile: false, logLevel: 'silent',
    build: { write: false, minify: false, rollupOptions: { input: { page: path.join(root, 'apps/share/src/fixture.ts'), review: path.join(root, 'packages/review/src/fixture.ts') } } },
    plugins: [{
      name: 'share-graph-fixture',
      resolveId(id) {
        if (id.endsWith('/apps/share/src/fixture.ts') || id.endsWith('/packages/review/src/fixture.ts')) return id
      },
      load(id) {
        if (id.endsWith('/apps/share/src/fixture.ts')) return pageSource
        if (id.endsWith('/packages/review/src/fixture.ts')) return 'import { createElement } from "react"; console.log(createElement("p"))'
      },
      generateBundle(_options, bundle) {
        assertShareGraph(Object.values(bundle).filter(item => item.type === 'chunk'), root)
      },
    }],
  })
  await fixture('console.log("page")')
  for (const source of ['import { version } from "react"; console.log(version)', 'void import("react")']) {
    await assert.rejects(fixture(source), /Forbidden share dependency/, source)
  }
})

test('real bundler graph: an artifact-views module the marketing islands share with review fails the build', async () => {
  // Both entries load the same artifact-views module, so the bundler puts it in
  // a chunk both load; review's rule refuses it. Loaded by marketing alone, it passes.
  const fixture = (reviewSource: string) => build({
    configFile: false, logLevel: 'silent',
    build: { write: false, minify: false, rollupOptions: { input: { marketing: path.join(root, 'apps/marketing/src/fixture.ts'), review: path.join(root, 'packages/review/src/fixture.ts') } } },
    plugins: [{
      name: 'share-graph-marketing-fixture',
      resolveId(id) {
        if (id.endsWith('/apps/marketing/src/fixture.ts') || id.endsWith('/packages/review/src/fixture.ts')) return id
        if (id === './dashboard.ts') return path.join(root, 'packages/artifact-views/src/model.ts')
      },
      load(id) {
        if (id.endsWith('/apps/marketing/src/fixture.ts')) return 'import { statusLabel } from "./dashboard.ts"; console.log(statusLabel)'
        if (id.endsWith('/packages/review/src/fixture.ts')) return reviewSource
      },
      generateBundle(_options, bundle) {
        assertShareGraph(Object.values(bundle).filter(item => item.type === 'chunk'), root)
      },
    }],
  })
  await fixture('console.log("review")')
  await assert.rejects(fixture('import { statusLabel } from "./dashboard.ts"; console.log(statusLabel)'), /Forbidden share dependency/)
})

test('CHROMIUM selects the executable and turns its sandbox on', () => {
  assert.deepEqual(launchOptions('chromium', {}), { headless: true, timeout: 30000, chromiumSandbox: false })
  assert.deepEqual(launchOptions('chromium', { CHROMIUM: '/opt/chromium-sandboxed' }), {
    headless: true, timeout: 30000, executablePath: '/opt/chromium-sandboxed', chromiumSandbox: true,
  })
  assert.deepEqual(launchOptions('firefox', { CHROMIUM: '/opt/chromium-sandboxed' }), { headless: true, timeout: 30000 })
})

test('share stylesheets may not reference remote, protocol-relative or imported files', () => {
  for (const bad of ['a{background:url(https://example.com/x.png)}', 'a{background:url(HTTP://example.com/x)}', 'a{background:url(//example.com/x)}', '@import "x.css";', '@IMPORT url(x.css);', '/*# sourceMappingURL=x.map */']) {
    assert.match(bad, FORBIDDEN_STYLE, bad)
  }
  assert.doesNotMatch(':root{--rd-foreground:#0a0a0a}a{color:var(--rd-link)}', FORBIDDEN_STYLE)
})

test('a stylesheet names only woff2 files beside it', () => {
  const css = '@font-face{src:url(./a-AbC_12-x.woff2) format("woff2")}@font-face{src:url("b-12345678.woff2")}a{b:url( \'./a-AbC_12-x.woff2\' )}'
  assert.deepEqual(fontsOf('assets/review-1.css', css), ['assets/a-AbC_12-x.woff2', 'assets/b-12345678.woff2'])
  assert.deepEqual(fontsOf('assets/page-1.css', '.card{max-width:420px}'), [])
  for (const bad of ['url(../x.woff2)', 'url(fonts/x.woff2)', 'url(x.woff)', 'url(x.png)', 'url(x.woff2?v=1)', 'url(data:font/woff2;base64,AA)', 'url(/x.woff2)', 'URL(x.ttf)']) {
    assert.throws(() => fontsOf('assets/review-1.css', `a{b:${bad}}`), /is not a font beside it/, bad)
  }
})

test('a lazy chunk carrying CSS is reported, eager CSS is not', () => {
  const record = (more: Partial<AssetRecord> = {}): AssetRecord => ({ type: 'script', imports: [], dynamicImports: [], css: [], workers: [], fonts: [], ...more })
  const style: AssetRecord = { type: 'style', imports: [], dynamicImports: [], css: [], workers: [], fonts: [] }
  const manifest: Manifest = {
    version: 3, entries: {}, workers: {},
    assets: {
      'assets/entry.js': record({ css: ['assets/entry.css'], dynamicImports: ['assets/lazy.js'] }),
      'assets/lazy.js': record({ imports: ['assets/shared.js'] }),
      'assets/shared.js': record({ css: ['assets/lazy.css', 'assets/entry.css'] }),
      'assets/entry.css': style,
      'assets/lazy.css': style,
    },
  }
  assert.deepEqual(lazyStyles(manifest, 'assets/entry.js'), ['assets/lazy.css'])
  manifest.assets['assets/shared.js']!.css = ['assets/entry.css']
  assert.deepEqual(lazyStyles(manifest, 'assets/entry.js'), [])
})

test('classic-script check rejects module syntax only', () => {
  for (const bad of ['import{a}from"./x.js";a()', 'export{a}', 'x();import"./y.js"', 'import("./z.js")', 'new URL("x",import.meta.url)']) assert.match(bad, CLASSIC_FORBIDDEN, bad)
  assert.doesNotMatch('/* empty css */function e(e,t){for(let n of e.querySelectorAll(`form[data-keep-fragment]`)){}}e(document,window.location);', CLASSIC_FORBIDDEN)
})
