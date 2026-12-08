// Viewer browser gates: node scripts/run.mjs viewer FIXTURE OUTPUT. The Go
// test TestViewerBrowser starts the production content handler on
// disposable state and passes FIXTURE (artifact URLs, stored-byte hashes and
// the control URL). Artifact hosts are *.localhost, which Chromium resolves
// to loopback, so these gates run on Chromium only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'
import { launchOptions } from './browser-launch.ts'
import { recordViolationEvents, watchCSP } from './browser-harness.mjs'
import { assetURL, closure, manifest } from './share-build.mjs'

const [raw, output] = process.argv.slice(3)
const fixture = JSON.parse(raw ?? '{}')
const { urls, sha256 } = fixture
assert.match(urls?.control ?? '', /^http:\/\/127\.0\.0\.1:\d+$/, 'the control URL must be the local fixture server')
assert.ok(output, 'OUTPUT directory is required')
await mkdir(output, { recursive: true })
const port = new URL(urls.control).port

// Only the fixture server is reachable: its loopback control host and its
// *.localhost artifact hosts on the same port.
function local(url) {
  const u = new URL(url)
  return u.port === port && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname.endsWith('.localhost'))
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

// The policy lists exactly the entry's manifest closure on the artifact
// origin, and the legacy viewer script nowhere.
function assertEntryPolicy(csp, entry, origin) {
  const files = [...closure(manifest.entries[entry], true)]
  const scripts = files.filter(f => manifest.assets[f].type === 'script').map(f => origin + assetURL(f))
  assert.deepEqual(directive(csp, 'script-src').sort(), scripts.sort(), `${entry} script-src is its exact closure`)
  assert.doesNotMatch(csp, /viewer\.js|unsafe-eval|strict-dynamic|blob:|\*/)
  assert.doesNotMatch(directive(csp, 'script-src').join(' '), /unsafe-inline|'self'/)
}

async function noViolations(page, violations, label) {
  assert.deepEqual(await page.evaluate(() => window.cspViolations), [], `${label} violation events`)
  assert.deepEqual(violations, [], `${label} console violations`)
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

// ---- plaintext viewer: frame following, feedback, live reload, counting ----
async function viewerGate(browser) {
  const ctx = await context(browser, { viewport: { width: 1280, height: 800 } })
  try {
    const page = await ctx.newPage()
    const violations = watchCSP(page)
    // The bytes the frame's first document actually received.
    const framed = page.waitForResponse(r => r.request().frame() !== page.mainFrame() && new URL(r.url()).pathname === '/')
    const origin = urls.site.replace(/\/$/, '')
    const response = await page.goto(urls.site)
    const csp = response.headers()['content-security-policy']
    assertEntryPolicy(csp, 'frame', origin)
    assert.deepEqual(directive(csp, 'connect-src'), [origin + '/__redrop/feedback', origin + '/__redrop/live'], 'connect-src is exactly the enabled capabilities')
    const frame = page.frameLocator('#rd-frame')
    await expect(frame.locator('h1')).toHaveText('Version 1 text')

    // The frame shows the uploaded bytes exactly, with nothing injected.
    assert.equal(hash(await (await framed).body()), sha256.site, 'the framed artifact bytes are unchanged')
    assert.equal(await page.evaluate(() => document.getElementById('rd-frame').contentDocument.scripts.length), 0)

    // The address bar follows the frame.
    await frame.locator('#next').click()
    await expect(frame.locator('h1')).toHaveText('Second page')
    await expect.poll(() => page.evaluate(() => location.pathname + location.hash)).toBe('/second.html#part')

    // Live: the stream opened.
    await expect.poll(() => page.evaluate(() => document.getElementById('rd-live').hidden)).toBe(false)
    assert.equal(await views('site'), 1, 'the top-level load counted one view')
    // Without the visit cookie, any further counting request would record
    // another view: frame loads, assets, live and feedback must not.
    await ctx.clearCookies()

    // Feedback quotes the selection in the frame and files the version on screen.
    await page.evaluate(() => {
      const doc = document.getElementById('rd-frame').contentDocument
      const text = doc.querySelector('p').firstChild
      const range = doc.createRange()
      range.setStart(text, text.data.indexOf('are wrong'))
      range.setEnd(text, text.data.indexOf(' here'))
      doc.getSelection().removeAllRanges()
      doc.getSelection().addRange(range)
    })
    await page.locator('.rd-i').click()
    await expect(page.locator('#rd-fb-quote-text')).toHaveText('are wrong')
    await page.locator('#rd-fb-body').fill('Check the totals')
    await page.locator('#rd-fb-send').click()
    await expect(page.locator('#rd-fb-status')).toHaveText('Thanks, your feedback was sent.')
    await page.keyboard.press('Escape')

    // A new version reloads the frame's page in place and updates the panel.
    await control('publish')
    await expect(frame.locator('p')).toContainText('version 2')
    await expect(page.locator('#rd-shown')).toContainText('Version 2')
    assert.equal(await page.evaluate(() => location.pathname + location.hash), '/second.html#part')

    // A server restart ends the stream with reconnect; one reconnect follows
    // after 25 seconds (real time: the reconnect is the page's own timer)
    // and the next version arrives over it.
    await control('restart')
    await expect.poll(() => page.evaluate(() => document.getElementById('rd-live').hidden)).toBe(true)
    // The delay itself is pinned by the live unit tests (RECONNECT_MS).
    await expect.poll(() => page.evaluate(() => document.getElementById('rd-live').hidden), { timeout: 35_000 }).toBe(false)
    await control('publish')
    await expect(frame.locator('p')).toContainText('version 3')

    // Feedback after live reload is filed against the new version.
    await page.locator('.rd-i').click()
    await page.locator('#rd-fb-body').fill('Still wrong')
    await page.locator('#rd-fb-send').click()
    await expect(page.locator('#rd-fb-status')).toHaveText('Thanks, your feedback was sent.')
    const comments = await control('feedback', 'GET')
    assert.deepEqual(comments.map(c => [c.Version, c.Page, c.Body, c.Quote?.Exact ?? null]), [
      [1, '/second.html#part', 'Check the totals', 'are wrong'],
      [3, '/second.html#part', 'Still wrong', null],
    ])
    assert.equal(await views('site'), 1, 'frame reloads, assets, live and feedback count no view')
    await noViolations(page, violations, 'viewer')
    await page.screenshot({ path: path.join(output, 'viewer-live.png') })
  } finally { await ctx.close() }
}

// ---- file page media player ----
const LAYOUTS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
]

async function playerGate(browser, layout, colorScheme) {
  const label = `player ${layout.name} ${colorScheme}`
  const ctx = await context(browser, { ...layout, colorScheme })
  try {
    const page = await ctx.newPage()
    const violations = watchCSP(page)
    const response = await page.goto(urls.audio)
    assertEntryPolicy(response.headers()['content-security-policy'], 'file', urls.audio.replace(/\/$/, ''))
    await expect(page.locator('.rd-controls')).toBeVisible()
    assert.equal(await page.evaluate(() => document.querySelector('audio').controls), false, 'native controls go after the replacement mounts')
    await expect.poll(() => page.locator('#rd-media-info').textContent()).toBe(' · 0:06')

    // Keyboard: play and pause, seek, volume, theater, the shortcut dialog.
    await page.locator('h1').click()
    await page.keyboard.press('k')
    await expect.poll(() => page.evaluate(() => document.querySelector('audio').paused)).toBe(false)
    await expect(page.locator('.rd-controls button[aria-label="Pause"]')).toBeVisible()
    await page.keyboard.press('k')
    await expect.poll(() => page.evaluate(() => document.querySelector('audio').paused)).toBe(true)
    await page.keyboard.press('5')
    await expect.poll(() => page.evaluate(() => Math.round(document.querySelector('audio').currentTime))).toBe(3)
    await page.keyboard.press('ArrowDown')
    assert.equal(await page.evaluate(() => document.querySelector('audio').volume), 0.95)
    await page.keyboard.press('t')
    assert.equal(await page.locator('[data-file-viewer]').getAttribute('data-media-mode'), 'theater')
    await page.keyboard.press('?')
    await expect(page.locator('dialog.rd-shortcuts')).toBeVisible()
    await expect(page.locator('dialog.rd-shortcuts button')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.locator('dialog.rd-shortcuts')).toBeHidden()
    // Typing in the feedback field is never a shortcut.
    await page.locator('.rd-i').click()
    await page.locator('#rd-fb-body').fill('k')
    assert.equal(await page.evaluate(() => document.querySelector('audio').paused), true)
    await page.keyboard.press('Escape')
    await page.keyboard.press('t')

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${label} horizontal overflow`)
    await noViolations(page, violations, label)
    await page.screenshot({ path: path.join(output, `player-${layout.name}-${colorScheme}.png`), fullPage: true })
  } finally { await ctx.close() }
}

// ---- native fallback, failures, image zoom and raw bytes ----
async function nativeFallback(browser) {
  for (const mode of ['no JS', 'failed media chunk']) {
    const ctx = await context(browser, { javaScriptEnabled: mode !== 'no JS' })
    try {
      // The lazy closure is the media chunk and the shared chunks it imports
      // (the icon builder); failing the media chunk itself fails the player.
      const lazy = [...closure(manifest.entries.file, true)].filter(f => !closure(manifest.entries.file, false).has(f))
      const media = lazy.filter(f => /^assets\/media-/.test(f))
      if (mode === 'failed media chunk') {
        assert.equal(media.length, 1, 'one lazy media chunk')
        await ctx.route('**' + assetURL(media[0]), route => route.abort())
      }
      const page = await ctx.newPage()
      await page.goto(urls.audio)
      await expect.poll(() => page.evaluate(() => document.querySelector('audio').readyState >= 1)).toBe(true)
      assert.equal(await page.evaluate(() => document.querySelector('audio').controls), true, `${mode}: native controls stay`)
      assert.equal(await page.locator('.rd-controls').count(), 0, `${mode}: no partial player`)
      await expect(page.locator('a', { hasText: 'Download' })).toBeVisible()
    } finally { await ctx.close() }
  }
}

async function mediaFailure(browser) {
  const ctx = await context(browser)
  try {
    const page = await ctx.newPage()
    await page.goto(urls.video)
    await expect(page.locator('.rd-media-status')).toHaveText('This media could not be played. Try Open raw or Download.')
    // Without a usable stream there is nothing to seek.
    assert.equal(await page.locator('.rd-seek').isDisabled(), true)
  } finally { await ctx.close() }
}

async function imageZoom(browser) {
  const ctx = await context(browser, { viewport: { width: 1024, height: 700 } })
  try {
    const page = await ctx.newPage()
    await page.goto(urls.image)
    const image = page.locator('[data-media] img')
    await expect(image).toHaveAttribute('aria-label', 'Zoom to actual size')
    await expect(page.locator('#rd-media-info')).toHaveText(' · 2400 × 1400')
    await image.click()
    await expect(page.locator('[data-file-viewer]')).toHaveAttribute('data-media-mode', 'actual')
    assert.ok(await page.evaluate(() => document.querySelector('[data-media]').scrollWidth > innerWidth), 'actual size scrolls')
    await image.focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-file-viewer]')).toHaveAttribute('data-media-mode', 'fit')
  } finally { await ctx.close() }
}

// Open raw and Download, followed as top-level navigations, return exactly
// the stored bytes. (The file page's policy allows no fetch, so the links
// are requested with the context's cookies.)
async function rawBytes(browser) {
  const ctx = await context(browser)
  try {
    const page = await ctx.newPage()
    for (const id of ['audio', 'image']) {
      await page.goto(urls[id])
      const hrefs = await page.locator('.actions a').evaluateAll(links => links.map(a => a.href))
      assert.equal(hrefs.length, 2)
      for (const href of hrefs) {
        const response = await ctx.request.get(href, { headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' } })
        assert.equal(response.status(), 200, href)
        assert.equal(hash(await response.body()), sha256[id], `${id} ${href}`)
      }
    }
  } finally { await ctx.close() }
}

// Failures are reported, not thrown: the runner (jiti) evaluates a module
// again after a top-level throw, which would rerun these stateful gates
// against a server they already changed and hide the first error.
const browser = await chromium.launch(launchOptions('chromium'))
try {
  await viewerGate(browser)
  for (const layout of LAYOUTS) {
    for (const scheme of ['light', 'dark']) await playerGate(browser, layout, scheme)
  }
  await nativeFallback(browser)
  await mediaFailure(browser)
  await imageZoom(browser)
  await rawBytes(browser)
  console.log('chromium: viewer CSP, frame following, feedback quote/version, live reload and reconnect, view counting, player desktop/phone light/dark keyboard, native fallback, media failure, image zoom and raw bytes passed')
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally { await browser.close() }
