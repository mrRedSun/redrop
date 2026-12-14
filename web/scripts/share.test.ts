import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { build } from 'vite'
import { launchOptions } from './browser-launch.ts'
import { assertShareGraph, assertShareModules, type GraphChunk } from './share-graph.ts'
import { CLASSIC_FORBIDDEN, FORBIDDEN_STYLE, fontsOf, lazyStyles, type AssetRecord, type Manifest } from './share-rules.ts'
import { toggleTheme } from '../share/theme.ts'

const root = path.resolve(import.meta.dirname, '..')
test('share theme is origin-local DOM-only state with system fallback', () => {
  const element = { dataset: {} as DOMStringMap }
  toggleTheme(element, true)
  assert.equal(element.dataset.theme, 'light')
  toggleTheme(element, true)
  assert.equal(element.dataset.theme, 'dark')
})

test('resolved import policy allows share/shared only', () => {
  assertShareModules([path.join(root, 'share/entries/page.ts'), path.join(root, 'shared/tokens.css')], root)
  for (const file of ['src/main.tsx', 'src/api/redrop-api.ts', 'node_modules/react/index.js', 'node_modules/effect/dist/index.js', '../outside.ts']) {
    assert.throws(() => assertShareModules([path.join(root, file)], root), /Forbidden share dependency/)
  }
})

test('real bundler graph rejects static, lazy, re-export and transitive dashboard imports', async () => {
  // A virtual fixture is resolved to plausible source filenames. No production
  // source or output is changed, and the bundler really resolves every edge.
  for (const source of [
    'import "../src/forbidden.ts"',
    'export * from "../src/forbidden.ts"',
    'void import("../src/forbidden.ts")',
    'import "./transitive.ts"',
  ]) {
    await assert.rejects(build({
      configFile: false, logLevel: 'silent',
      build: { write: false, minify: false, rollupOptions: { input: path.join(root, 'share/fixture.ts') } },
      plugins: [{
        name: 'share-boundary-fixture',
        resolveId(id) {
          if (id.endsWith('/share/fixture.ts')) return id
          if (id === './transitive.ts') return path.join(root, 'shared/transitive.ts')
          if (id === '../src/forbidden.ts') return path.join(root, 'src/forbidden.ts')
        },
        load(id) {
          if (id.endsWith('/share/fixture.ts')) return source
          if (id.endsWith('/shared/transitive.ts')) return 'import "../src/forbidden.ts"'
          if (id.endsWith('/src/forbidden.ts')) return 'console.log("forbidden"); export const value = 1'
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

test('React, Effect and the review source are allowed only in chunks the review entry alone loads', () => {
  const reviewOnly = [
    chunk('assets/review-a.js', { isEntry: true, name: 'review', imports: ['assets/shared-b.js'], dynamicImports: ['assets/finish-c.js'], moduleIds: [at('review/entry.tsx'), REACT, at('node_modules/react-dom/client.js'), '\0rolldown/runtime.js'] }),
    chunk('assets/finish-c.js', { moduleIds: [at('review/ui/finish/finish-dialog.tsx'), at('node_modules/effect/dist/Schema.js'), at('src/components/ui/button.tsx')] }),
    chunk('assets/shared-b.js', { moduleIds: [at('share/lifecycle.ts')] }),
    chunk('assets/page-d.js', { isEntry: true, name: 'page', imports: ['assets/shared-b.js'], moduleIds: [at('share/entries/page.ts')] }),
  ]
  assertShareGraph(reviewOnly, root)
  const cases: [string, GraphChunk[]][] = [
    // A non-review entry pulling React in, statically or lazily.
    ['page entry', [chunk('assets/page-a.js', { isEntry: true, name: 'page', moduleIds: [at('share/entries/page.ts'), REACT] })]],
    ['page lazy chunk', [
      chunk('assets/page-a.js', { isEntry: true, name: 'page', dynamicImports: ['assets/lazy-b.js'], moduleIds: [at('share/entries/page.ts')] }),
      chunk('assets/lazy-b.js', { moduleIds: [at('node_modules/effect/dist/Schema.js')] }),
    ]],
    // A chunk the review entry shares with another entry or a worker.
    ['shared chunk', [
      chunk('assets/review-a.js', { isEntry: true, name: 'review', imports: ['assets/common-b.js'] }),
      chunk('assets/browse-c.js', { isEntry: true, name: 'browse', imports: ['assets/common-b.js'] }),
      chunk('assets/common-b.js', { moduleIds: [REACT] }),
    ]],
    ['worker', [chunk('assets/markdown-worker-a.js', { isEntry: true, name: 'markdown-worker', moduleIds: [at('node_modules/react-dom/client.js')] })]],
    // Even the review entry keeps the dashboard and the demo out.
    ['review dashboard', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('src/api/redrop-api.ts')] })]],
    ['review demo', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('review/demo/demo-transport.ts')] })]],
    ['review package', [chunk('assets/review-a.js', { isEntry: true, name: 'review', moduleIds: [at('node_modules/react-router/index.js')] })]],
  ]
  for (const [name, chunks] of cases) assert.throws(() => assertShareGraph(chunks, root), /Forbidden share dependency/, name)
  assert.throws(() => assertShareGraph([chunk('assets/page-a.js', { isEntry: true, name: 'page', moduleIds: ['\0virtual:other'] })], root), /virtual virtual:other/)
})

test('real bundler graph: a non-review entry that imports React fails, the review entry may', async () => {
  const fixture = (pageSource: string) => build({
    configFile: false, logLevel: 'silent',
    build: { write: false, minify: false, rollupOptions: { input: { page: path.join(root, 'share/fixture.ts'), review: path.join(root, 'review/fixture.ts') } } },
    plugins: [{
      name: 'share-graph-fixture',
      resolveId(id) {
        if (id.endsWith('/share/fixture.ts') || id.endsWith('/review/fixture.ts')) return id
      },
      load(id) {
        if (id.endsWith('/share/fixture.ts')) return pageSource
        if (id.endsWith('/review/fixture.ts')) return 'import { createElement } from "react"; console.log(createElement("p"))'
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
