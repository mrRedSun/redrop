// Page browser gates: node scripts/run.mjs pages FIXTURE OUTPUT. The Go test
// TestPagesBrowser starts the production content handler on disposable
// state (the fixture TestViewerBrowser uses) and passes FIXTURE. Every page
// kind is loaded in a real browser, with and without JS, and must carry
// exactly the policy derived here from the build manifest, load its one
// stylesheet and report no violation.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'
import { launchOptions } from './browser-launch.ts'
import { fixtureContext, watchCSP } from './browser-harness.mjs'
import { assetURL, closure, manifest, workerClosure } from './share-build.mjs'

const [raw, output] = process.argv.slice(3)
const fixture = JSON.parse(raw ?? '{}')
const { urls, password } = fixture
assert.match(urls?.control ?? '', /^http:\/\/127\.0\.0\.1:\d+$/, 'the control URL must be the local fixture server')
assert.ok(output, 'OUTPUT directory is required')
await mkdir(output, { recursive: true })

const context = (browser, options) => fixtureContext(browser, urls.control, options)
const control = async (action, method = 'POST') => {
  const response = await fetch(urls.control + '/control/' + action, { method })
  assert.ok(response.ok, `control ${action}: ${response.status}`)
  return response.status === 204 ? null : response.json()
}
const views = async id => (await control('views?id=' + id, 'GET')).views

// ---- the expected policies, from the manifest alone ----
const origin = url => url.replace(/\/$/, '')
const app = urls.control
const port = new URL(app).port
const files = (entry, type) => [...closure(manifest.entries[entry], true)].filter(f => manifest.assets[f].type === type).map(assetURL).sort()
const on = (host, paths) => paths.map(p => host + p).join(' ')
const policy = (...parts) => ["default-src 'none'", ...parts].join('; ')
const entry = (host, name) => [`script-src ${on(host, files(name, 'script'))}`, `style-src ${on(host, files(name, 'style'))}`]
const card = files('page', 'style')
const embedded = `frame-ancestors 'self' ${app}`
const noForms = ["form-action 'none'", "base-uri 'none'"]

// The code browser profile: the browse entry, exactly its two workers and
// their static imports, and connections to the two preview prefixes and,
// with feedback on, the feedback endpoint. Never 'unsafe-inline'.
const code = origin(urls.code)
const workerSources = [...new Set(Object.values(manifest.workers).flatMap(w => [...workerClosure(w, false)]))].map(assetURL).sort()
const browseCSP = policy(...entry(code, 'browse'), "img-src 'self'", `worker-src ${on(code, workerSources)}`,
  `connect-src ${code}/__redrop/browse/ ${code}/__redrop/source/ ${code}/__redrop/feedback`, ...noForms, embedded)
assert.equal(files('browse', 'style').length, 1, 'one browse stylesheet')

// One stylesheet per page kind; the card stylesheet is the page entry's.
assert.equal(card.length, 1, 'one card stylesheet')
assert.deepEqual(files('gate', 'style'), card, 'the gate uses the card stylesheet')
assert.deepEqual(files('encrypted', 'style'), files('frame', 'style'), 'both viewers use the viewer stylesheet')

const PAGES = {
  apex: { url: urls.apex, status: 200, css: card, js: true,
    csp: policy(...entry(origin(urls.apex), 'page'), "img-src 'self'", ...noForms, embedded) },
  miss: { url: 'http://zzzzzzzzzzzzzzzzzzzzzzzzzz.localhost:' + port + '/', status: 404, css: card,
    csp: policy(`style-src ${on(`http://*.localhost:${port}`, card)}`, "img-src 'self'", ...noForms, embedded) },
  listing: { url: urls.tree + 'docs/', status: 200, css: card,
    csp: policy(`style-src ${on(origin(urls.tree), card)}`, "img-src 'self'", ...noForms, embedded) },
  gate: { url: urls.gated, status: 200, css: card, js: true,
    csp: policy(...entry(origin(urls.gated), 'gate'), "img-src 'self'", "form-action 'self'", "base-uri 'none'", embedded) },
  file: { url: urls.text, status: 200, css: files('file', 'style'), js: true,
    csp: policy(...entry(origin(urls.text), 'file'), "img-src 'self'", "media-src 'self'", "frame-src 'self'", ...noForms, embedded) },
  media: { url: urls.audio, status: 200, css: files('file', 'style'), js: true,
    csp: policy(...entry(origin(urls.audio), 'file'), "img-src 'self'", "media-src 'self'", "frame-src 'self'", `connect-src ${origin(urls.audio)}/__redrop/feedback`, ...noForms, embedded) },
  frame: { url: urls.site, status: 200, css: files('frame', 'style'), js: true,
    csp: policy(...entry(origin(urls.site), 'frame'), "img-src 'self'", "frame-src 'self' http: https:", `connect-src ${origin(urls.site)}/__redrop/feedback ${origin(urls.site)}/__redrop/live`, ...noForms, "frame-ancestors 'none'") },
  // Without a key the encrypted viewer opens nothing: its entry runs, the
  // guard installs and the page says so, all under the strict profile.
  encrypted: { url: urls.sealed, status: 200, css: files('encrypted', 'style'), js: true,
    csp: policy(...entry(origin(urls.sealed), 'encrypted'), "img-src 'self'", "frame-src 'self' http: https:", `connect-src ${origin(urls.sealed)}/__redrop/v/`, `worker-src ${origin(urls.sealed)}/__redrop/e2e-sw.js`, ...noForms, "frame-ancestors 'none'") },
  // The code browser: a folder with its rendered README, a highlighted Go
  // file and a rendered Markdown file, all under the one strict profile.
  browse: { url: code + '/__redrop/browse/', status: 200, css: files('browse', 'style'), js: true, csp: browseCSP },
  browseCode: { url: code + '/__redrop/browse/main.go', status: 200, css: files('browse', 'style'), js: true, csp: browseCSP },
  browseMarkdown: { url: code + '/__redrop/browse/README.md', status: 200, css: files('browse', 'style'), js: true, csp: browseCSP },
  intake: { url: app + '/e/amber-otter-quilt-river', status: 200, css: ['/e2e/intake.css'], js: true,
    csp: policy(`script-src ${app}/e2e/intake.js`, `style-src ${app}/e2e/intake.css`, ...noForms, "frame-ancestors 'none'") },
  helper: { url: urls.sealed + '__redrop/e2e-intake', status: 200, css: card, js: true,
    csp: policy(`script-src ${origin(urls.sealed)}/__redrop/e2e-intake.js`, `style-src ${on(origin(urls.sealed), card)}`, ...noForms, "frame-ancestors 'none'") },
}

async function noViolations(page, violations, label) {
  assert.deepEqual(await page.evaluate(() => window.cspViolations ?? []), [], `${label} violation events`)
  assert.deepEqual(violations, [], `${label} console violations`)
}

// The page linked exactly its expected stylesheet, the stylesheet applied
// (the generated tokens resolve), and no style element or nonce exists. The
// server HTML has no style attribute either; the player's CSSOM writes add
// some at run time, which CSP does not govern.
async function assertStyled(page, name, css, html) {
  assert.doesNotMatch(html, /<style|\sstyle=|nonce/i, `${name} server HTML has inline style or a nonce`)
  const state = await page.evaluate(() => ({
    links: [...document.querySelectorAll('link[rel=stylesheet]')].map(link => new URL(link.href).pathname),
    sheets: document.styleSheets.length,
    rules: document.styleSheets[0]?.cssRules.length ?? 0,
    token: getComputedStyle(document.documentElement).getPropertyValue('--rd-foreground').trim(),
    inline: document.querySelectorAll('style, [nonce], meta[property=csp-nonce]').length,
  }))
  assert.deepEqual(state.links, css, `${name} stylesheet tags`)
  assert.equal(state.sheets, 1, `${name} loaded one stylesheet`)
  assert.ok(state.rules > 0 && state.token !== '', `${name} stylesheet applied`)
  assert.equal(state.inline, 0, `${name} has inline style or a nonce`)
}

// The code browser's script-built DOM (DOMPurify-sanitized Markdown, the
// highlighter's token spans) needs no inline style: with JS the rendering
// is shown and no element in the page carries a style attribute; without
// JS the escaped source stays.
async function browseRendered(page, name, js) {
  const label = `${name} ${js ? 'JS' : 'no JS'}`
  if (name === 'browseCode') {
    if (js) await expect(page.locator('#rd-code .rd-tok-keyword').first()).toHaveText('package')
    else assert.equal(await page.locator('.rd-tok-keyword').count(), 0, `${label} highlighted without JS`)
  } else {
    const rendered = page.locator(name === 'browse' ? '.rd-readme .rd-markdown' : 'section[data-file] .rd-markdown')
    if (js) {
      await expect(rendered.locator('h1')).toHaveText('Fixture code')
      await expect(rendered.locator('table td').first()).toHaveText('1')
      await expect(rendered.locator('em')).toHaveText('emphasis')
      await expect(rendered.locator('a[href*="main.go"]')).toBeVisible()
    } else {
      await expect(rendered).toBeHidden()
      await expect(page.locator(name === 'browse' ? '.rd-readme-source' : '#rd-code')).toContainText('# Fixture code')
    }
  }
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[style]')].map(e => e.outerHTML.slice(0, 120))), [], `${label} has style attributes`)
}

// ---- every page kind: exact policy, its stylesheet, no violation ----
async function everyPageKind(browser) {
  for (const js of [true, false]) {
    const ctx = await context(browser, { javaScriptEnabled: js })
    try {
      for (const [name, kind] of Object.entries(PAGES)) {
        const page = await ctx.newPage()
        const violations = watchCSP(page)
        const response = await page.goto(kind.url)
        const label = `${name} ${js ? 'JS' : 'no JS'}`
        assert.equal(response.status(), kind.status, `${label} status`)
        assert.equal(response.headers()['content-security-policy'], kind.csp, `${label} policy`)
        await page.waitForLoadState('load')
        await assertStyled(page, label, kind.css, await response.text())
        if (js && name === 'apex') await expect(page.locator('[data-share-theme]')).toBeVisible()
        // The Open button stays hidden through its paragraph until a key
        // imports; this link has none.
        if (name === 'intake') await expect(page.locator('#rd-intake-actions')).toBeHidden()
        if (name === 'intake') await expect(page.locator('#rd-intake-open')).toBeHidden()
        if (js && name === 'encrypted') await expect(page.locator('#rd-e2e-msg')).toBeVisible()
        if (js && name === 'encrypted') await expect(page.locator('#rd-e2e-boot')).toHaveCount(0)
        if (!js && name === 'encrypted') await expect(page.locator('noscript p.rd-e2e-msg')).toBeVisible()
        if (!js && name === 'encrypted') await expect(page.locator('#rd-e2e-boot')).toBeHidden()
        if (js && name === 'media') await expect(page.locator('.rd-controls')).toBeVisible()
        if (js && name === 'frame') await expect(page.frameLocator('#rd-frame').locator('h1')).toHaveText('Version 1 text')
        if (name.startsWith('browse')) await browseRendered(page, name, js)
        await noViolations(page, violations, label)
        await page.close()
      }
    } finally { await ctx.close() }
  }
}

// ---- gates: privacy, a wrong password, and the fragment through Open ----
async function gateKeepsFragment(browser) {
  const ctx = await context(browser)
  try {
    const page = await ctx.newPage()
    const violations = watchCSP(page)
    await page.goto(urls.gated + 'second.html#part')
    await expect(page.locator('h1')).toHaveText('This link is password protected')
    // The gate says nothing of the artifact: no title, kind, file or content.
    const html = await page.content()
    for (const secret of ['Fixture gated', 'Second page', 'index.html', 'bundle']) assert.ok(!html.includes(secret), `the gate reveals ${secret}`)
    assert.equal(await views('gated'), 0, 'a gate counts no view')

    await page.locator('input[name=password]').fill('wrong password')
    const refused = page.waitForResponse(r => r.url().includes('/__redrop/open') && r.request().method() === 'POST')
    await page.locator('button[type=submit]').click()
    assert.equal((await refused).status(), 401)
    await expect(page.locator('[role=alert]')).toBeVisible()
    assert.equal(await page.evaluate(() => location.hash), '#part', 'the refused gate keeps the fragment')

    await page.locator('input[name=password]').fill(password)
    await page.locator('button[type=submit]').click()
    await expect(page.frameLocator('#rd-frame').locator('h1')).toHaveText('Second page')
    await expect.poll(() => page.evaluate(() => location.pathname + location.hash), { message: 'Open keeps the path and fragment' }).toBe('/second.html#part')
    assert.equal(await views('gated'), 1, 'Open counts one view')
    await noViolations(page, violations, 'gate')
  } finally { await ctx.close() }

  // Without JS the gate still opens; keeping the fragment needs JS.
  const plain = await context(browser, { javaScriptEnabled: false })
  try {
    const page = await plain.newPage()
    await page.goto(urls.gated + 'second.html#part')
    await page.locator('input[name=password]').fill(password)
    await page.locator('button[type=submit]').click()
    await page.waitForURL(url => url.pathname === '/second.html')
    await expect(page.locator('#rd-frame')).toHaveAttribute('src', '/second.html')
  } finally { await plain.close() }
}

// ---- one-time links: one visit opens, every later visitor gets the miss ----
async function oneTimeVisit(browser) {
  const first = await context(browser)
  try {
    const page = await first.newPage()
    await page.goto(urls.once)
    await expect(page.locator('main p').first()).toContainText('It can be opened only once')
    await page.locator('button[type=submit]').click()
    await expect(page.frameLocator('#rd-frame').locator('h1')).toHaveText('Version 1 text')
    assert.equal(await views('once'), 1)
    await page.reload()
    await expect(page.frameLocator('#rd-frame').locator('h1')).toHaveText('Version 1 text')
    assert.equal(await views('once'), 1, 'the visit survives a reload without another view')
  } finally { await first.close() }

  const second = await context(browser)
  try {
    const page = await second.newPage()
    const response = await page.goto(urls.once)
    assert.equal(response.status(), 404)
    assert.equal(response.headers()['content-security-policy'], PAGES.miss.csp, 'a used one-time link is the uniform miss')
    const used = await response.text()
    const unknown = await (await page.goto(PAGES.miss.url)).text()
    assert.equal(used, unknown, 'the miss looks like an unknown link')
  } finally { await second.close() }
}

// ---- the info panel: server-rendered text, native popover, details fallback ----
function withoutPopoverAPI() {
  delete HTMLElement.prototype.showPopover
}

// The rules a browser without the Popover API applies, made unconditional
// through the CSSOM (which CSP does not govern), so a browser that has the
// API can exercise them.
function applyFallbackRules() {
  for (const sheet of document.styleSheets) {
    for (const rule of [...sheet.cssRules]) {
      if (rule instanceof CSSSupportsRule && rule.conditionText.includes('popover-open')) {
        for (const inner of [...rule.cssRules]) sheet.insertRule(inner.cssText, sheet.cssRules.length)
      }
    }
  }
}

async function panelFallbacks(browser) {
  for (const js of [true, false]) {
    const label = js ? 'JS' : 'no JS'
    // Native popover, and readable server-rendered times.
    const ctx = await context(browser, { javaScriptEnabled: js })
    try {
      const page = await ctx.newPage()
      await page.goto(urls.text)
      await expect(page.locator('.rd-info-toggle')).toBeHidden()
      await page.locator('button.rd-i').click()
      await expect(page.locator('#rd-info')).toBeVisible()
      if (!js) await expect(page.locator('#rd-shown')).toContainText('UTC')
      await page.keyboard.press('Escape')
      await expect(page.locator('#rd-info')).toBeHidden()
    } finally { await ctx.close() }

    // Without the Popover API: the details toggle opens and closes the panel.
    const fallback = await context(browser, { javaScriptEnabled: js })
    try {
      if (js) await fallback.addInitScript(withoutPopoverAPI)
      const page = await fallback.newPage()
      const violations = watchCSP(page)
      await page.goto(urls.text)
      await page.evaluate(applyFallbackRules)
      const summary = page.locator('.rd-info-toggle > summary')
      await expect(page.locator('button.rd-i')).toBeHidden()
      await expect(summary).toBeVisible()
      await expect(page.locator('#rd-info')).toBeHidden()
      await summary.click()
      await expect(page.locator('#rd-info')).toBeVisible()
      await expect(page.locator('#rd-info')).toContainText('Version 1')
      if (js) {
        await expect(page.locator('button.rd-i')).toHaveAttribute('aria-expanded', 'true')
        await page.keyboard.press('Escape')
      } else {
        await summary.click()
      }
      await expect(page.locator('#rd-info')).toBeHidden()
      await noViolations(page, violations, `panel fallback ${label}`)
      await page.screenshot({ path: path.join(output, `panel-fallback-${js ? 'js' : 'no-js'}.png`) })
    } finally { await fallback.close() }
  }
}

// ---- the player's runtime geometry under the strict policy ----
async function mediaUnderStrictPolicy(browser) {
  const ctx = await context(browser, { viewport: { width: 1024, height: 700 } })
  try {
    const page = await ctx.newPage()
    const violations = watchCSP(page)
    await page.goto(urls.audio)
    await expect(page.locator('.rd-controls')).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.querySelector('audio').readyState >= 1)).toBe(true)
    await page.locator('h1').click()
    await page.keyboard.press('5') // seek to half of the six seconds
    await expect.poll(() => page.evaluate(() => Math.round(document.querySelector('audio').currentTime))).toBe(3)
    const progress = () => page.evaluate(() => getComputedStyle(document.querySelector('.rd-timeline')).getPropertyValue('--viewer-played').trim())
    await expect.poll(progress, { message: 'progress reaches the timeline' }).toBe('50%')
    const played = await page.evaluate(() => {
      const track = document.querySelector('.rd-buffered')
      return {
        variable: getComputedStyle(document.querySelector('.rd-timeline')).getPropertyValue('--viewer-played').trim(),
        ratio: parseFloat(getComputedStyle(track, '::after').width) / track.getBoundingClientRect().width,
      }
    })
    assert.equal(played.variable, '50%', 'progress reaches the timeline')
    assert.ok(Math.abs(played.ratio - 0.5) < 0.02, `progress is drawn: ${played.ratio}`)
    // The lazy media chunk injected no link (the file page renders exactly
    // one, its stylesheet) and nothing carries a nonce.
    assert.deepEqual(await page.evaluate(() => [document.querySelectorAll('link').length, document.querySelectorAll('[nonce]').length]), [1, 0])
    await noViolations(page, violations, 'media progress')

    await page.goto(urls.image)
    await expect(page.locator('[data-file-viewer]')).toHaveAttribute('data-media-mode', 'fit')
    const fit = await page.evaluate(() => {
      const preview = document.querySelector('[data-media]')
      return { variable: preview.style.getPropertyValue('--viewer-media-height'), height: preview.getBoundingClientRect().height }
    })
    assert.match(fit.variable, /^\d+(\.\d+)?px$/, 'the player sets the fitted height')
    assert.ok(Math.abs(parseFloat(fit.variable) - fit.height) < 1, `the fitted height applies: ${fit.variable} vs ${fit.height}`)
    await noViolations(page, violations, 'media height')
  } finally { await ctx.close() }
}

// ---- listings: breadcrumbs, folders and Browse files without JS ----
async function listing(browser) {
  const ctx = await context(browser, { javaScriptEnabled: false })
  try {
    const page = await ctx.newPage()
    await page.goto(urls.tree + 'docs/guide/')
    await expect(page.locator('.rd-crumbs [aria-current=page]')).toHaveText('guide')
    await page.locator('.rd-crumbs a', { hasText: 'docs' }).click()
    await expect(page.locator('h1')).toHaveText('/docs/')
    await expect(page.locator('.files a', { hasText: 'guide/' })).toBeVisible()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    // A listing open to browsing links its folder's code browser view, and
    // so does a single file's page; both load under their own profiles.
    await page.getByRole('link', { name: 'Browse files' }).click()
    await expect(page.locator('#rd-doc-title')).toHaveText('/docs/')
    await page.goto(urls.text)
    await page.getByRole('link', { name: 'Browse files' }).click()
    await expect(page.locator('#rd-doc-title')).toContainText('notes.txt')
    await expect(page.locator('#rd-code')).toContainText('<script>alert(1)</script> stays text')
  } finally { await ctx.close() }
}

// Failures are reported, not thrown: see viewer-browser.mjs.
const browser = await chromium.launch(launchOptions('chromium'))
try {
  await everyPageKind(browser)
  await gateKeepsFragment(browser)
  await oneTimeVisit(browser)
  await panelFallbacks(browser)
  await mediaUnderStrictPolicy(browser)
  await listing(browser)
  console.log(`chromium: exact CSP for ${Object.keys(PAGES).length} page kinds with and without JS, gate privacy, POST and fragment, one-time visits, panel popover and details fallback, player progress and height under the strict policy, the code browser's rendering without inline styles, and listings with their Browse files links passed`)
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally { await browser.close() }
