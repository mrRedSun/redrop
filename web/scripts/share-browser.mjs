// Share build browser gates. They load the built, embedded assets from the Go
// server with its production CSP, never a Vite page with a relaxed policy.
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { expect } from '@playwright/test'
import { localContext, recordViolationEvents, watchCSP } from './browser-harness.mjs'
import { ASSET_PREFIX as PREFIX, BUDGET, assetURL, closure, manifest } from './share-build.mjs'

// The apex loads the page entry: its closure, lazy chunks included, is the
// exact policy and the complete cold load.
const apexFiles = closure(manifest.entries.page, true)
const filesOfType = type => [...apexFiles].filter(file => manifest.assets[file].type === type)

// directive returns one CSP directive's sources, or undefined if absent.
function directive(csp, name) {
  for (const part of csp.split(';')) {
    const [directiveName, ...sources] = part.trim().split(/\s+/)
    if (directiveName === name) return sources
  }
  return undefined
}

// The apex policy lists exactly the page entry's files, each as one full URL.
function assertExactPolicy(csp, base) {
  assert.match(csp, /^default-src 'none';/)
  const scripts = filesOfType('script').map(file => base + assetURL(file))
  const styles = filesOfType('style').map(file => base + assetURL(file))
  assert.deepEqual(directive(csp, 'script-src').sort(), scripts.sort(), 'script-src is the exact manifest closure')
  // 'unsafe-inline' covers the layout's inline <style> until the strict-CSP phase.
  assert.deepEqual(directive(csp, 'style-src').sort(), ["'unsafe-inline'", ...styles].sort(), 'style-src is the exact manifest closure')
  assert.equal(directive(csp, 'worker-src'), undefined, 'no worker is built yet')
  assert.doesNotMatch(csp, /unsafe-eval|strict-dynamic|blob:|\*/)
}

// Blocked storage cannot break a DOM-only optional enhancement.
function blockStorage() {
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, { get() { throw new DOMException('Blocked', 'SecurityError') } })
  }
}

// The entry, its stylesheet and its lazy chunk all load under the policy,
// through keyboard and touch, with no violation and no horizontal overflow.
async function enhancementUnderCSP(browser, base, engine) {
  const context = await localContext(browser, base, { colorScheme: 'light', viewport: { width: 320, height: 800 }, hasTouch: true })
  try {
    await context.addInitScript(blockStorage)
    await context.addInitScript(recordViolationEvents)
    const page = await context.newPage()
    const violations = watchCSP(page)
    const assets = []
    page.on('response', response => {
      if (new URL(response.url()).pathname.startsWith(PREFIX)) assets.push(response)
    })
    const response = await page.goto(base + '/fixtures/apex')
    assertExactPolicy(response.headers()['content-security-policy'], base)
    const button = page.locator('[data-share-theme]')
    await expect(button).toBeVisible()
    await button.focus()
    await page.keyboard.press('Enter') // loads the lazy chunk
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await button.tap()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'mobile overflow')
    assert.deepEqual(await page.evaluate(() => window.cspViolations), [], `${engine} violation events`)
    assert.deepEqual(violations, [], `${engine} console violations`)
    return await coldLoadSizes(assets)
  } finally { await context.close() }
}

// Every manifest file was fetched once, from a fresh profile, and nothing
// else was. Sizes are gzip of the actual transferred bodies.
async function coldLoadSizes(responses) {
  const sizes = { script: 0, style: 0 }
  const seen = new Set()
  for (const response of responses) {
    const file = 'assets/' + new URL(response.url()).pathname.slice(PREFIX.length)
    assert.ok(apexFiles.has(file), `asset outside the page entry ${file}`)
    assert.equal(seen.has(file), false, `duplicate cold request ${file}`)
    seen.add(file)
    assert.equal(response.status(), 200)
    assert.equal(response.headers()['x-content-type-options'], 'nosniff')
    sizes[manifest.assets[file].type] += gzipSync(await response.body(), { level: 9 }).length
  }
  assert.equal(seen.size, apexFiles.size, 'entry, lazy chunk and stylesheet all loaded')
  assert.ok(sizes.script <= BUDGET.script, `cold JS ${sizes.script} exceeds ${BUDGET.script} gzip bytes`)
  assert.ok(sizes.style <= BUDGET.style, `cold CSS ${sizes.style} exceeds ${BUDGET.style} gzip bytes`)
  return sizes
}

// Only exact manifest paths answer. Everything else is the uniform 404:
// no redirect, directory listing, decoded alias or fallback file.
async function exactLookup(browser, base) {
  const context = await localContext(browser, base)
  try {
    const entry = manifest.entries.page.slice('assets/'.length)
    const exact = await context.request.get(base + PREFIX + entry)
    assert.equal(exact.status(), 200)
    const misses = ['', 'missing-12345678.js', '%2e%2e%2fviewer.js', '..%2fviewer.js', 'index.html', entry + '/', entry + '?v=1', '%' + entry.charCodeAt(0).toString(16) + entry.slice(1)]
    for (const miss of misses) {
      const response = await context.request.get(base + PREFIX + miss, { maxRedirects: 0 })
      assert.equal(response.status(), 404, PREFIX + miss)
      assert.equal(response.headers().location, undefined, `redirect for ${PREFIX + miss}`)
    }
  } finally { await context.close() }
}

// Without JavaScript the server page is complete and the control stays hidden.
async function withoutJS(browser, base) {
  const context = await localContext(browser, base, { javaScriptEnabled: false })
  try {
    const page = await context.newPage()
    await page.goto(base + '/fixtures/apex')
    await expect(page.locator('h1')).toHaveText('redrop')
    await expect(page.locator('[data-share-theme]')).toBeHidden()
  } finally { await context.close() }
}

// A failed lazy chunk leaves the server page usable.
async function failedChunk(browser, base) {
  const lazy = manifest.assets[manifest.entries.page].dynamicImports[0]
  assert.ok(lazy, 'the build has a lazy chunk to fail')
  const context = await localContext(browser, base)
  try {
    await context.route('**' + assetURL(lazy), route => route.abort())
    const page = await context.newPage()
    await page.goto(base + '/fixtures/apex')
    await page.locator('[data-share-theme]').click()
    await expect(page.locator('[data-share-theme]')).toBeHidden()
    await expect(page.locator('h1')).toHaveText('redrop')
  } finally { await context.close() }
}

export async function shareGates(browser, base, engine) {
  const sizes = await enhancementUnderCSP(browser, base, engine)
  await exactLookup(browser, base)
  await withoutJS(browser, base)
  await failedChunk(browser, base)
  console.log(`${engine}: exact CSP and lookup, lazy chunk, storage, keyboard/touch, no-JS and failed chunk passed; cold gzip JS ${sizes.script} CSS ${sizes.style}`)
}
