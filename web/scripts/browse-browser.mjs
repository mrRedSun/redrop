// Code browser browser gates: node scripts/run.mjs browse FIXTURE OUTPUT.
// TestBrowseBrowser starts the production content handler on disposable
// state and passes FIXTURE (artifact URLs, the stored main.go and the
// control URL). Artifact hosts are *.localhost, so this runs on Chromium.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'
import { launchOptions } from './browser-launch.ts'
import { recordViolationEvents, watchCSP } from './browser-harness.mjs'
import { assetURL, closure, manifest, workerClosure } from './share-build.mjs'

const [raw, output] = process.argv.slice(3)
const fixture = JSON.parse(raw ?? '{}')
const { urls, mainGo } = fixture
assert.match(urls?.control ?? '', /^http:\/\/127\.0\.0\.1:\d+$/, 'the control URL must be the local fixture server')
assert.ok(output, 'OUTPUT directory is required')
await mkdir(output, { recursive: true })
const port = new URL(urls.control).port
const origin = urls.code.replace(/\/$/, '')
const gatedOrigin = urls.gated.replace(/\/$/, '')

function local(url) {
  const u = new URL(url)
  return u.port === port && (u.hostname === '127.0.0.1' || u.hostname.endsWith('.localhost'))
}

async function context(browser, options = {}) {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', ...options })
  await ctx.route('**/*', route => (local(route.request().url()) ? route.continue() : route.abort('blockedbyclient')))
  await ctx.addInitScript(recordViolationEvents)
  ctx.setDefaultTimeout(10000)
  ctx.setDefaultNavigationTimeout(15000)
  return ctx
}

const control = async (action, method = 'POST') => {
  const response = await fetch(urls.control + '/control/' + action, { method })
  assert.ok(response.ok, `control ${action}: ${response.status}`)
  return response.status === 204 ? null : response.json()
}
const views = async id => (await control('views?id=' + id, 'GET')).views

function directive(csp, name) {
  for (const part of csp.split(';')) {
    const [directiveName, ...sources] = part.trim().split(/\s+/)
    if (directiveName === name) return sources
  }
  return undefined
}

async function noViolations(page, violations, label) {
  assert.deepEqual(await page.evaluate(() => window.cspViolations), [], `${label} violation events`)
  assert.deepEqual(violations, [], `${label} console violations`)
}

const workerURL = name => assetURL(manifest.workers[name])
const fileURL = (p, query = '') => `${origin}/__redrop/browse/${p}${query}`

// ---- the file view: CSP, workers, highlighting, selection, copy, more lines ----
async function fileGate(browser) {
  const ctx = await context(browser, { viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
  try {
    const page = await ctx.newPage()
    const violations = watchCSP(page)
    const started = page.waitForEvent('worker')
    // A refused worker import fails as a request, not as a page console message.
    const refused = []
    ctx.on('requestfailed', r => { if (refused.length < 20) refused.push(`${r.url()} ${r.failure()?.errorText}`) })
    const response = await page.goto(fileURL('src/main.go', '#L3-L5'))
    const csp = response.headers()['content-security-policy']
    // The code profile: the browse entry's exact closure, and exactly its two workers.
    const scripts = [...closure(manifest.entries.browse, true)].filter(f => manifest.assets[f].type === 'script').map(f => origin + assetURL(f))
    assert.deepEqual(directive(csp, 'script-src').sort(), scripts.sort(), 'script-src is the browse closure')
    // worker-src: exactly the two workers and their static imports, which a
    // browser fetches as worker requests under this page's policy.
    const workerSources = [...new Set(Object.values(manifest.workers).flatMap(w => [...workerClosure(w, false)]))].map(f => origin + assetURL(f))
    assert.deepEqual(directive(csp, 'worker-src').sort(), workerSources.sort(), 'worker-src is exactly the workers and their static imports')
    assert.doesNotMatch(csp, /unsafe-|strict-dynamic|blob:|\*|'sha|'nonce/)
    assert.ok(!directive(csp, 'script-src').some(s => s === "'self'"))
    // One build stylesheet, no inline style allowance (the strict profile).
    const styles = [...closure(manifest.entries.browse, false)].filter(f => manifest.assets[f].type === 'style').map(f => origin + assetURL(f))
    assert.equal(styles.length, 1, 'the browse page has one stylesheet')
    assert.deepEqual(directive(csp, 'style-src'), styles, 'style-src is the browse stylesheet')
    // The worker runs under its own policy, which lists exactly its imports.
    assert.equal((await started).url(), origin + workerURL('highlight'))
    const workerCSP = (await page.request.get(origin + workerURL('highlight'))).headers()['content-security-policy']
    const imports = [...workerClosure(manifest.workers.highlight, true)].filter(f => f !== manifest.workers.highlight).map(f => origin + assetURL(f))
    assert.deepEqual(directive(workerCSP, 'script-src').sort(), imports.sort(), 'the worker may import exactly its chunks')
    assert.deepEqual(directive(workerCSP, 'default-src'), ["'none'"])

    // Highlighting arrives as allowlisted spans, so the worker and its lazy
    // Go grammar loaded under the worker's policy; the source is unchanged.
    await expect(page.locator('#rd-code .rd-tok-keyword').first()).toHaveText('package')
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.rd-lc')].map(e => e.textContent).join('')), mainGo, 'highlighting keeps the exact source')
    assert.equal(await page.locator('#rd-code script, #rd-code img, #rd-code [onclick]').count(), 0)
    assert.deepEqual(refused, [], 'no worker or grammar request was refused')

    // #L3-L5 selects an inclusive range; click and Shift-click change it.
    await expect(page.locator('.rd-line[data-selected]')).toHaveCount(3)
    await page.locator('#L7 .rd-ln').click()
    await page.locator('#L9 .rd-ln').click({ modifiers: ['Shift'] })
    assert.equal(await page.evaluate(() => location.hash), '#L7-L9')
    await expect(page.locator('.rd-line[data-selected]')).toHaveCount(3)
    await page.getByRole('button', { name: 'Copy lines' }).click()
    await expect(page.locator('#rd-status')).toHaveText('Copied lines 7–9.')
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '// line 3\n// line 4\n// line 5', 'copied lines exclude numbers')
    await page.getByRole('button', { name: 'Copy file' }).click()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), mainGo)

    // The keyboard equivalent, and an explained invalid anchor.
    await page.getByLabel('Lines').fill('99999')
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await expect(page.locator('#rd-status')).toContainText('not in this file')
    await page.getByLabel('Lines').fill('2-3')
    await page.getByLabel('Lines').press('Enter')
    assert.equal(await page.evaluate(() => location.hash), '#L2-L3')

    // Wrap is a pressed-state button; bidi controls are reported and marked.
    const wrap = page.getByRole('button', { name: 'Wrap lines' })
    await expect(wrap).toHaveAttribute('aria-pressed', 'false')
    await wrap.click()
    await expect(wrap).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.rd-warning')).toContainText('bidirectional control')
    await expect(page.locator('.rd-line[data-bidi]')).toHaveCount(1)
    await noViolations(page, violations, 'file view')
    await page.screenshot({ path: path.join(output, 'browse-file.png'), fullPage: true })
  } finally { await ctx.close() }
}

// ---- more lines, counting and the old-version switch ----
async function streamingGate(browser) {
  const ctx = await context(browser, { viewport: { width: 1280, height: 900 } })
  try {
    const page = await ctx.newPage()
    const violations = watchCSP(page)
    const before = await views('code')
    await page.goto(fileURL('big.txt', '?redrop-version=1'))
    assert.equal(await views('code'), before + 1, 'a top-level visit counts once')
    await ctx.clearCookies() // any counting request would now record another view
    await expect(page.locator('.rd-line')).toHaveCount(2000)
    await expect(page.getByRole('button', { name: 'Copy loaded text' })).toBeVisible()
    const more = page.getByRole('button', { name: 'Show more lines' })
    await more.click()
    await expect(page.locator('.rd-line')).toHaveCount(4000)
    await more.click()
    await expect(page.locator('.rd-line')).toHaveCount(5000)
    await expect(more).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Copy file' })).toBeVisible()
    await expect(page.locator('#L5000 .rd-lc')).toHaveText('row 5000\n')
    // Folder expansion: typed JSON requests, never counted.
    await page.goto(fileURL('', '?redrop-version=1'))
    await ctx.clearCookies()
    const counted = await views('code')
    await page.getByRole('button', { name: 'Show the files in src/' }).click()
    await expect(page.locator('.rd-tree').getByRole('link', { name: 'main.go' })).toBeVisible()
    await page.getByRole('button', { name: 'Show the files in lib/' }).click()
    await expect(page.locator('.rd-tree').getByRole('link', { name: 'util.go' })).toBeVisible()
    assert.equal(await views('code'), counted, 'tree and source fetches never count')
    await noViolations(page, violations, 'streaming')

    // A pinned page whose version stops being viewable reads no further.
    await page.goto(fileURL('big.txt', '?redrop-version=1'))
    await control('publish')
    await page.getByRole('button', { name: 'Show more lines' }).click()
    await expect(page.locator('#rd-status')).toContainText('no longer available')
    await expect(page.locator('.rd-line')).toHaveCount(2000)
  } finally { await ctx.close() }
}

// ---- Markdown: rendered README and file, sanitized, snapshot-local ----
async function markdownGate(browser) {
  const ctx = await context(browser, { viewport: { width: 1280, height: 900 } })
  try {
    const page = await ctx.newPage()
    const violations = watchCSP(page)
    const external = []
    page.on('request', request => { if (!local(request.url())) external.push(request.url()) })
    await page.goto(fileURL(''))
    const readme = page.locator('.rd-readme .rd-markdown')
    await expect(readme.locator('h1')).toHaveText('Fixture project')
    await expect(page.locator('.rd-readme pre[data-text]')).toBeHidden()
    assert.equal(await readme.locator('script').count(), 0)
    await expect(readme).toContainText('<script>alert(1)</script>')
    assert.equal(await readme.locator('a').first().getAttribute('href'), '/__redrop/browse/docs/next.md?redrop-version=1')
    const images = readme.locator('img')
    await expect(images).toHaveCount(1)
    assert.equal(await images.getAttribute('src'), '/img/logo.png?redrop-version=1')
    await expect.poll(() => images.evaluate(img => img.complete && img.naturalWidth)).toBe(8)
    assert.deepEqual(external, [], 'no external request, the tracker image included')

    // A Markdown file renders in place of its source; Source is a real link.
    await page.goto(fileURL('README.md'))
    await expect(page.locator('section[data-file] .rd-markdown h1')).toHaveText('Fixture project')
    await expect(page.locator('#rd-code')).toBeHidden()
    await page.getByRole('link', { name: 'Source' }).click()
    await expect(page.locator('#rd-code')).toBeVisible()
    assert.match(page.url(), /redrop-view=source/)
    assert.equal(await page.locator('.rd-markdown:not([hidden])').count(), 0)
    await noViolations(page, violations, 'markdown')
  } finally { await ctx.close() }
}

// ---- failure keeps usable source: a blocked worker and a blocked chunk ----
async function failureGate(browser) {
  const ctx = await context(browser, { viewport: { width: 1280, height: 900 } })
  try {
    await ctx.route(/highlight-worker-|markdown-worker-|render-client-/, route => route.abort('blockedbyclient'))
    const page = await ctx.newPage()
    await page.goto(fileURL('src/main.go'))
    await expect(page.locator('.rd-code-tools')).toBeVisible()
    await page.waitForTimeout(500)
    assert.equal(await page.locator('.rd-tok-keyword').count(), 0)
    await expect(page.locator('#L1 .rd-lc')).toHaveText('package main\n')
    await page.goto(fileURL(''))
    await expect(page.locator('.rd-readme pre[data-text]')).toBeVisible()
    await expect(page.locator('.rd-readme pre[data-text]')).toContainText('# Fixture project')
  } finally { await ctx.close() }
}

// ---- without JavaScript: escaped source, line anchors, links ----
async function noScriptGate(browser) {
  const ctx = await context(browser, { viewport: { width: 1280, height: 900 }, javaScriptEnabled: false })
  try {
    const page = await ctx.newPage()
    const violations = watchCSP(page)
    await page.goto(fileURL('src/main.go', '#L20'))
    await expect(page.locator('#L20')).toBeVisible()
    assert.equal(await page.locator('.rd-code-tools').count(), 0)
    assert.equal(await page.locator('#L1 .rd-lc').textContent(), 'package main\n')
    await page.goto(fileURL(''))
    await expect(page.locator('.rd-readme pre[data-text]')).toContainText('<script>alert(1)</script>')
    assert.equal(await page.locator('.rd-readme script').count(), 0)
    await page.goto(fileURL('README.md'))
    await expect(page.locator('[data-markdown-note]')).toBeVisible()
    await expect(page.locator('#rd-code')).toBeVisible()
    await page.getByRole('link', { name: 'big.txt' }).first().click()
    await expect(page.locator('#rd-truncated')).toBeVisible()
    assert.deepEqual(violations, [], 'no-JS console violations')
  } finally { await ctx.close() }
}

// ---- 320 px: no page overflow; code scrolls in its own region ----
async function narrowGate(browser) {
  const ctx = await context(browser, { viewport: { width: 320, height: 640 } })
  try {
    const page = await ctx.newPage()
    const violations = watchCSP(page)
    for (const target of [fileURL(''), fileURL('long.txt'), fileURL('README.md'), fileURL('src/main.go'), fileURL('src/wide.go')]) {
      await page.goto(target)
      await page.waitForLoadState('networkidle')
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      assert.ok(overflow <= 0, `${target} overflows the page by ${overflow}px at 320px`)
    }
    // Code does not wrap by default and scrolls inside its region; prose wraps.
    await page.goto(fileURL('src/wide.go'))
    const region = page.getByRole('region', { name: 'Source of wide.go' })
    assert.ok(await region.evaluate(e => e.scrollWidth > e.clientWidth), 'unwrapped code scrolls inside its region')
    await page.goto(fileURL('long.txt'))
    await expect(page.getByRole('button', { name: 'Wrap lines' })).toHaveAttribute('aria-pressed', 'true')
    // The folder column is a closed Files disclosure above the document.
    const files = page.locator('#rd-tree')
    assert.equal(await files.evaluate(e => e.open), false)
    await files.locator('summary').click()
    await expect(files.getByRole('link', { name: 'big.txt' })).toBeVisible()
    // Every exposed control has a name. Line-number links are hidden from
    // assistive technology and are not tab stops.
    const unnamed = await page.evaluate(() => [...document.querySelectorAll('button, a[href], input, summary')]
      .filter(e => e.getClientRects().length && !e.closest('[aria-hidden="true"]') && !(e.getAttribute('aria-label') || e.textContent.trim() || e.labels?.length)).map(e => e.outerHTML.slice(0, 80)))
    assert.deepEqual(unnamed, [], 'controls without an accessible name')
    assert.equal(await page.locator('a.rd-ln:not([tabindex="-1"])').count(), 0)
    await page.screenshot({ path: path.join(output, 'browse-320.png'), fullPage: true })
    await noViolations(page, violations, '320px')
  } finally { await ctx.close() }
}

// ---- the gate returns to the browse view with its line fragment ----
async function gateGate(browser) {
  const ctx = await context(browser, { viewport: { width: 1280, height: 900 } })
  try {
    const page = await ctx.newPage()
    const target = `${gatedOrigin}/__redrop/browse/src/main.go#L4`
    await page.goto(target)
    await page.getByRole('button', { name: 'Open' }).click()
    await expect.poll(() => page.url()).toBe(target)
    await expect(page.locator('.rd-line[data-selected]')).toHaveCount(1)
    await expect(page.locator('#L4[data-selected]')).toHaveCount(1)
    assert.equal(await views('gated'), 1, 'Open counted the one view')
  } finally { await ctx.close() }
}

// ---- a site closed to browsing: uniform misses and no "Browse files" link ----
async function closedGate(browser) {
  const ctx = await context(browser, { viewport: { width: 1280, height: 900 } })
  try {
    const page = await ctx.newPage()
    const browseLink = page.locator('a', { hasText: 'Browse files' })
    await page.goto(origin + '/')
    await expect(browseLink).toHaveCount(1)
    await control('browse-files?on=0')
    try {
      for (const target of ['/__redrop/browse/', '/__redrop/browse/src/main.go', '/__redrop/browse/?redrop-format=tree', '/__redrop/source/src/main.go?redrop-version=1']) {
        assert.equal((await page.goto(origin + target)).status(), 404, `closed ${target}`)
      }
      await page.goto(origin + '/')
      await expect(browseLink).toHaveCount(0)
    } finally { await control('browse-files?on=1') }
    assert.equal((await page.goto(fileURL('src/main.go'))).status(), 200, 'reopened at once')
  } finally { await ctx.close() }
}

const browser = await chromium.launch(launchOptions('chromium'))
try {
  await fileGate(browser)
  await markdownGate(browser)
  await failureGate(browser)
  await noScriptGate(browser)
  await narrowGate(browser)
  await gateGate(browser)
  await closedGate(browser)
  await streamingGate(browser) // last: it publishes version 2 and closes older versions
  console.log('code browser browser gates passed')
} finally { await browser.close() }
