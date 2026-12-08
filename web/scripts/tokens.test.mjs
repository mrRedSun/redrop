import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { browserCSS, composite, contrast, generate, validate } from './gen-tokens.mjs'

const tokens = JSON.parse(await readFile(new URL('../design/tokens.json', import.meta.url), 'utf8'))
test('generated browser, mail and Go adapters have no drift', async () => {
  await generate(true)
  assert.equal(browserCSS(tokens), browserCSS(structuredClone(tokens)))
})
test('check mode detects drift without overwriting it, and generation repairs it offline', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'redrop-token-test-'))
  try {
    const source = fileURLToPath(new URL('../', import.meta.url))
    for (const directory of ['design', 'shared']) await cp(path.join(source, directory), path.join(root, 'web', directory), { recursive: true })
    const entry = path.join(root, 'web/scripts/gen-tokens.mjs')
    await mkdir(path.dirname(entry), { recursive: true })
    await cp(path.join(source, 'scripts/gen-tokens.mjs'), entry)
    const run = (...args) => spawnSync(process.execPath, [entry, ...args], { encoding: 'utf8', cwd: tmpdir(), timeout: 10000 })
    assert.equal(run().status, 0)
    assert.equal(run('--check').status, 0)
    const generated = path.join(root, 'web/shared/tokens.css')
    await writeFile(generated, 'intentional drift')
    const failed = run('--check')
    assert.equal(failed.status, 1)
    assert.match(failed.stderr, /Generated token drift/)
    assert.equal(await readFile(generated, 'utf8'), 'intentional drift')
    assert.equal(run().status, 0)
    assert.equal(run('--check').status, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
test('both themes pass text and focus contrast on actual surfaces', () => validate(tokens))
test('transparent colors are composited, not treated as opaque', () => {
  assert.deepEqual(composite([0, 0, 0, .5], [255, 255, 255]), [127.5, 127.5, 127.5])
  assert.equal(contrast([255, 255, 255, 0], [255, 255, 255]), 1)
  const bad = structuredClone(tokens)
  bad.colors.faint = [0, 0, 0, .1]
  bad.themes.light['muted-foreground'] = 'faint'
  assert.throws(() => validate(bad), /< 4.5/)
})
test('invalid colors, references, dimensions and contrast fail closed', () => {
  for (const mutate of [
    t => { t.version = 2 },
    t => { t.colors.white = [256, 0, 0] },
    t => { t.colors.white = [0, 0, 0, 2] },
    t => { t.themes.light.foreground = 'missing' },
    t => { delete t.themes.dark.link },
    t => { t.dimensions.radius = -1 },
    t => { delete t.dimensions.radius },
    t => { delete t.lineHeights.body },
    t => { t.fonts.sans = 'url(https://example.com)' },
    t => { t.themes.light.foreground = 'white' },
    t => { t.themes.dark.ring = 'ink' },
  ]) {
    const bad = structuredClone(tokens)
    mutate(bad)
    assert.throws(() => validate(bad))
  }
})
test('CSS adapters select system dark without JS and preserve dashboard class selection', () => {
  const css = browserCSS(tokens)
  assert.match(css, /:root:not\(\.light\):not\(\[data-theme="light"\]\)/)
  assert.match(css, /:root\.dark, :root\[data-theme="dark"\]/)
  assert.match(css, /--rd-border: rgba\(255, 255, 255, 0.1\)/)
})
test('source consumers contain no copied palette or artifact reset', async () => {
  for (const name of ['shared/ui/page.css', 'shared/ui/viewer.css', 'shared/ui/recipes.css', 'src/index.css', 'emails/layout.tsx', 'emails/invite.tsx', 'emails/alert.tsx', 'emails/test.tsx']) {
    const source = await readFile(new URL(`../${name}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /#[0-9a-f]{3,8}\b|oklch\(|rgba?\(/i, name)
    if (name.includes('shared/ui')) {
      assert.doesNotMatch(source, /@import|@apply|--rd-(?:background|foreground):/)
      assert.doesNotMatch(source, /:\s+(?:has|not|is)\(/, 'pseudo-class formatting must preserve selector syntax')
    }
  }
})
