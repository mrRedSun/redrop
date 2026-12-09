import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { build } from 'vite'
import { launchOptions } from './browser-launch.ts'
import { assertShareModules } from './share-graph.ts'
import { CLASSIC_FORBIDDEN, FORBIDDEN_STYLE, lazyStyles, type AssetRecord, type Manifest } from './share-rules.ts'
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

test('a lazy chunk carrying CSS is reported, eager CSS is not', () => {
  const record = (more: Partial<AssetRecord> = {}): AssetRecord => ({ type: 'script', imports: [], dynamicImports: [], css: [], workers: [], ...more })
  const style: AssetRecord = { type: 'style', imports: [], dynamicImports: [], css: [], workers: [] }
  const manifest: Manifest = {
    version: 2, entries: {}, workers: {},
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
