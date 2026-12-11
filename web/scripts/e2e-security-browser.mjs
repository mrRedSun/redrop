// Cross-engine browser checks of the encrypted viewer's security-core, run by
// the Go test TestE2EBrowser against the real app and the built assets:
//
//   node scripts/e2e-security-browser.mjs links.json
//
// links.json holds {link, content, app}: the full link (key included, never
// printed), the artifact's address and the app origin. Every engine checks
// the no-JS pages, fail-closed behaviour and storage failure. An engine that
// opens the page (secure context, service workers, Navigation API) also
// checks the navigation guard and the encrypted code browser (browsing); one
// that can't must say why and frame nothing.
// REDROP_BROWSERS selects engines, e.g. "chromium".
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium, firefox, webkit } from '@playwright/test'
import { launchOptions } from './browser-launch.ts'
import { deadline, keyHider, localContext, reporter, sameHosts, watchCSP } from './browser-harness.mjs'

const { link, content, app } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const key = link.split('#k=')[1]
const hide = keyHider(() => [key])
const engines = { chromium, firefox, webkit }
const RUN_MS = 6 * 60 * 1000
const report = reporter(hide)
const check = report.check
const inTime = deadline(report, RUN_MS)

// The fixed texts of the encrypted viewer (security-core/messages.ts).
const UNOPENED = /needs JavaScript|secure \(HTTPS\)|Navigation API|service workers|keep the key|key is missing/

// context opens a fresh browser context, like a new visitor, that reaches
// only the app and the artifact's host (another origin of the same server).
const context = (browser, options = {}) => localContext(browser, sameHosts(app, content), options)

const frameText = page => page.evaluate(() => {
  try { return document.getElementById('rd-frame').contentDocument.body.innerText } catch { return '' }
})
const note = page => page.evaluate(() => {
  const m = document.getElementById('rd-e2e-msg')
  return m && !m.hidden ? m.textContent : ''
})

// follow opens the full link like a visitor: the intake page, its Open
// button (a click opens the helper popup), then the artifact.
async function follow(page) {
  await page.goto(link)
  const open = page.locator('#rd-intake-open')
  await open.waitFor({ state: 'visible', timeout: 10000 })
  await open.click()
  await page.waitForURL(u => u.origin === new URL(content).origin, { timeout: 15000 })
  await page.waitForFunction(() => {
    const m = document.getElementById('rd-e2e-msg')
    const f = document.getElementById('rd-frame')
    let text = ''
    try { text = f.contentDocument.body.innerText } catch { /* not loaded */ }
    return (m && !m.hidden) || text.includes('e2e-browser-7731')
  }, null, { timeout: 20000 })
}

async function noScript(browser, engine) {
  const ctx = await context(browser, { javaScriptEnabled: false })
  try {
    const page = await ctx.newPage()
    const versionRequests = []
    page.on('request', r => { if (new URL(r.url()).pathname.startsWith('/__redrop/v/')) versionRequests.push(r.url()) })
    await page.goto(content)
    const text = await page.locator('body').innerText()
    check(`[${engine}] no-JS viewer explains that JavaScript is required`, /end-to-end encrypted\. Opening it needs JavaScript/.test(text), text)
    check(`[${engine}]   and frames nothing`, (await page.locator('#rd-frame').getAttribute('src')) === null && versionRequests.length === 0, versionRequests.join(' '))
    check(`[${engine}]   and hides the load-failure text`, !(await page.locator('#rd-e2e-boot').isVisible()))
    // A tab of its own: Playwright's WebKit (build 2388) fails a cross-site
    // navigation into a page with Cross-Origin-Opener-Policy, such as the
    // intake page (microsoft/playwright#44254).
    const intakePage = await ctx.newPage()
    await intakePage.goto(link)
    const intake = await intakePage.locator('body').innerText()
    check(`[${engine}] no-JS intake page explains that JavaScript is required`, /needs JavaScript/.test(intake), intake)
    check(`[${engine}]   and offers no Open button`, !(await intakePage.locator('#rd-intake-open').isVisible()))
  } finally { await ctx.close() }
}

// The page's own failure text: removed once the encrypted entry runs, shown
// when the entry fails to load, so the page is never blank.
async function failedEntry(browser, engine) {
  for (const fail of [false, true]) {
    const ctx = await context(browser)
    try {
      const page = await ctx.newPage()
      if (fail) await page.route(/\/__redrop\/assets\/encrypted-[^/]*\.js$/, route => route.abort('failed'))
      await page.goto(content)
      const boot = page.locator('#rd-e2e-boot')
      if (fail) {
        const text = await boot.isVisible() ? await boot.innerText() : ''
        check(`[${engine}] a failed entry: the page says it could not be opened`, /could not be opened/.test(text), text)
        check(`[${engine}]   and frames nothing`, (await page.locator('#rd-frame').getAttribute('src')) === null)
      } else {
        check(`[${engine}] the entry removes the load-failure text`, (await boot.count()) === 0)
      }
    } finally { await ctx.close() }
  }
}

// A damaged link opens nothing on the intake page, and shows no Open button
// (the shared stylesheet displays buttons even when they are hidden).
async function damagedIntake(browser, engine) {
  const ctx = await context(browser)
  try {
    const page = await ctx.newPage()
    await page.goto(link.split('#')[0] + '#k=' + key + '.')
    await page.waitForFunction(() => /damaged/.test(document.getElementById('rd-intake-msg').textContent), null, { timeout: 10000 }).catch(() => {})
    const msg = await page.locator('#rd-intake-msg').innerText()
    check(`[${engine}] a damaged link: the intake says so and shows no Open button`, /damaged/.test(msg) && !(await page.locator('#rd-intake-open').isVisible()), msg)
    check(`[${engine}]   and the fragment left the address bar`, !page.url().includes('#'), page.url())
  } finally { await ctx.close() }
}

// storageFails makes IndexedDB refuse on both origins, as some private
// windows do: the helper can't store the key, and the viewer can't read one.
function blockIndexedDB() {
  Object.defineProperty(window, 'indexedDB', { get() { return undefined } })
}

async function storageFailure(browser, engine) {
  const ctx = await context(browser)
  try {
    await ctx.addInitScript(blockIndexedDB)
    const page = await ctx.newPage()
    await page.goto(link)
    const open = page.locator('#rd-intake-open')
    const opened = await open.waitFor({ state: 'visible', timeout: 10000 }).then(() => true, () => false)
    if (opened) {
      await open.click()
      await page.waitForFunction(() => /keep the key|could not be opened|blocked/.test(document.getElementById('rd-intake-msg').textContent), null, { timeout: 20000 }).catch(() => {})
      const msg = await page.locator('#rd-intake-msg').innerText()
      check(`[${engine}] blocked storage: the intake says the key can't be kept`, /keep the key/.test(msg), msg)
      check(`[${engine}]   and stays on the app origin`, new URL(page.url()).origin === new URL(app).origin, page.url())
    } else {
      const msg = await page.locator('#rd-intake-msg').innerText()
      check(`[${engine}] blocked storage: an engine without WebCrypto here says why`, /secure \(HTTPS\)/.test(msg), msg)
    }
    // The viewer itself, with storage blocked, frames nothing.
    await page.goto(content)
    await page.waitForFunction(() => !document.getElementById('rd-e2e-msg').hidden, null, { timeout: 15000 }).catch(() => {})
    const shown = await note(page)
    check(`[${engine}] blocked storage: the viewer frames nothing and says why`, UNOPENED.test(shown) && (await page.locator('#rd-frame').getAttribute('src')) === null, shown)
  } finally { await ctx.close() }
}

// The guard, in an engine that opened the page: the artifact rewriting the
// address, the page's own fragment change and a navigation by the Navigation
// API are each cancelled, seen by no later listener, and end the artifact.
async function guard(browser, engine) {
  const attacks = {
    'the artifact rewrites the address': `parent.history.replaceState(null, '', '/#/stolen')`,
    'the artifact sets the fragment': `parent.location.hash = 'k=' + 'A'.repeat(43)`,
    'the artifact navigates by the Navigation API': `parent.navigation.navigate('#/elsewhere')`,
    // The guard must not read a NodeList's length through the prototype,
    // which the artifact can redefine to keep its frame.
    'the artifact hides the frames from a NodeList, then rewrites the address': `Object.defineProperty(parent.NodeList.prototype, 'length', { get() { return 0 } }); parent.history.replaceState(null, '', '/#x')`,
  }
  let opened = false
  for (const [name, attack] of Object.entries(attacks)) {
    const ctx = await context(browser)
    try {
      const page = await ctx.newPage()
      const violations = watchCSP(page, 5)
      await follow(page)
      const text = await frameText(page)
      if (!text.includes('e2e-browser-7731')) {
        const why = await note(page)
        check(`[${engine}] an engine that can't open the page says why and frames nothing`, UNOPENED.test(why) && (await page.locator('#rd-frame').getAttribute('src')) === null, why)
        return
      }
      opened = true
      check(`[${engine}] ${name}: the page opened under its CSP`, violations.length === 0, violations.join(' '))
      const before = page.url()
      check(`[${engine}] ${name}: the address holds no key`, !before.includes(key) && new URL(before).search === '?redrop-e2e=1', before)
      // A capturing listener the artifact adds after the guard sees nothing.
      const frame = page.frames().find(f => f !== page.mainFrame())
      await frame.evaluate(() => {
        parent.navigation.addEventListener('navigate', e => { parent.rdSeen = (parent.rdSeen || '') + e.destination.url }, true)
      })
      await frame.evaluate(attack).catch(() => {}) // the frame is removed during the call
      await page.waitForFunction(() => /new tab/.test(document.getElementById('rd-e2e-msg').textContent), null, { timeout: 5000 }).catch(() => {})
      const after = await page.evaluate(() => ({
        href: location.href,
        // Counted by index: an attack may have redefined NodeList's length.
        frames: (list => { let n = 0; while (list[n] !== undefined) n++; return n })(document.querySelectorAll('iframe, frame, object, embed')),
        seen: window.rdSeen || '',
        msg: document.getElementById('rd-e2e-msg').textContent,
      }))
      check(`[${engine}] ${name}: refused, and the page asks for a new tab`, /new tab/.test(after.msg), after.msg)
      check(`[${engine}]   the address never changed`, after.href === before, `${before} -> ${after.href}`)
      check(`[${engine}]   no later listener saw it`, after.seen === '', after.seen)
      check(`[${engine}]   every frame is gone`, after.frames === 0, String(after.frames))
    } finally { await ctx.close() }
  }
  if (opened) {
    // A relative link inside the decrypted page works and the address follows.
    const ctx = await context(browser)
    try {
      const page = await ctx.newPage()
      await follow(page)
      await page.frameLocator('#rd-frame').locator('#rel').click()
      await page.waitForFunction(() => {
        try { return document.getElementById('rd-frame').contentDocument.body.innerText.includes('two-7732') } catch { return false }
      }, null, { timeout: 10000 })
      await page.waitForFunction(() => location.hash === '#/docs/two.html', null, { timeout: 5000 }).catch(() => {})
      check(`[${engine}] a relative link decrypts the next page; the address follows in the fragment`, new URL(page.url()).hash === '#/docs/two.html', page.url())
    } finally { await ctx.close() }
  }
  return opened
}

// Names and text of the fixture's browsed files (internal/app
// e2e_browser_test.go), which must never leave the browser.
const PLAINTEXT = ['main.go', 'README', 'browse-src-4419', 'Readme heading 4419', 'two.html']
const leaks = text => PLAINTEXT.filter(s => text.includes(s)).concat(text.includes(key) ? ['the key'] : [])

// The encrypted code browser, in an engine that opened the page: the panel
// links it, it lists, renders, opens and selects within the page, and no
// request (path, query or body), console line or address holds a name, the
// source or the key. A same-document change it didn't make is refused and
// drops everything decrypted.
async function browsing(browser, engine) {
  const ctx = await context(browser)
  try {
    const page = await ctx.newPage()
    const requests = []
    const consoleLines = []
    ctx.on('request', r => { if (requests.length < 500) requests.push(`${r.method()} ${r.url().split('#')[0]} ${r.postData() ?? ''}`) })
    page.on('console', m => { if (consoleLines.length < 50) consoleLines.push(m.text()) })
    await follow(page)
    // The link sits in the closed info panel: shown means not hidden.
    const offered = await page.locator('#rd-e2e-browse-files').evaluate(p => !p.hidden && p.querySelector('a').getAttribute('href'))
    check(`[${engine}] browsing: the viewer panel offers Browse files`, offered === '/__redrop/browse/?redrop-e2e=1', String(offered))
    await page.goto(new URL('/__redrop/browse/?redrop-e2e=1', content).href)
    await page.locator('.rd-files').waitFor({ timeout: 15000 })
    const names = await page.locator('.rd-files tbody a').allInnerTexts()
    check(`[${engine}] browsing: the root lists the decrypted names`, names.join(' ') === 'docs/ src/ README.md index.html', names.join(' '))
    const heading = page.locator('.rd-readme .rd-markdown h1')
    await heading.waitFor({ timeout: 10000 }).catch(() => {})
    check(`[${engine}]   the README renders in the Markdown worker`, (await heading.isVisible()) && /Readme heading 4419/.test(await heading.innerText()))
    // A rendered local link is a route of this page.
    const local = await page.locator('.rd-readme .rd-markdown a').first().getAttribute('href')
    check(`[${engine}]   a rendered local link is a fragment route`, local === '/__redrop/browse/?redrop-e2e=1#/src/main.go', local)
    await page.locator('.rd-readme .rd-markdown a').first().click()
    await page.locator('.rd-line').first().waitFor({ timeout: 10000 }).catch(() => {})
    check(`[${engine}]   following it opens the file in the page`, new URL(page.url()).hash === '#/src/main.go' && (await page.locator('#rd-code').innerText()).includes('browse-src-4419'), page.url())
    await page.locator('.rd-crumbs a').first().click()
    await page.locator('.rd-files').waitFor({ timeout: 10000 })

    await page.locator('.rd-files a', { hasText: 'src/' }).click()
    await page.locator('.rd-files a', { hasText: 'main.go' }).click()
    await page.locator('.rd-line').first().waitFor({ timeout: 10000 })
    const source = await page.locator('#rd-code').innerText()
    check(`[${engine}] browsing: a file opens in the page, its path in the fragment`, source.includes('browse-src-4419') && new URL(page.url()).hash === '#/src/main.go' && new URL(page.url()).pathname === '/__redrop/browse/', page.url())
    await page.waitForFunction(() => document.querySelector('#rd-code [class^="rd-tok-"]') !== null, null, { timeout: 10000 }).catch(() => {})
    check(`[${engine}]   highlighting runs in its worker under the page's policy`, await page.locator('#rd-code [class^="rd-tok-"]').count() > 0)
    await page.locator('a.rd-ln[data-n="3"]').click({ force: true })
    check(`[${engine}]   a line number selects the line through the guard`, new URL(page.url()).hash === '#/src/main.go#L3' && (await note(page)) === '', page.url())
    await page.reload()
    await page.locator('.rd-line[data-selected]').first().waitFor({ timeout: 10000 }).catch(() => {})
    check(`[${engine}]   a reload keeps the file and the selected line`, (await page.locator('#L3[data-selected]').count()) === 1, page.url())

    // Nothing left the browser: every request names only the page, assets
    // and opaque ciphertext objects.
    const plainRequests = requests.filter(r => leaks(r).length > 0)
    check(`[${engine}] browsing: no request holds a name, source text or the key`, plainRequests.length === 0, plainRequests.join(' | '))
    const versionSpace = requests.filter(r => r.includes('/__redrop/v/') && !/\/__redrop\/v\/\d+\/(manifest|[a-z2-7]{26}|)(\?|\s|$)/.test(r.split(' ')[1]))
    check(`[${engine}]   the version space is asked only for opaque objects`, versionSpace.length === 0, versionSpace.join(' | '))
    const unexpected = requests.filter(r => /\/__redrop\/(browse\/[^?]|source\/|feedback)/.test(r))
    check(`[${engine}]   and never for a browse path, source or feedback`, unexpected.length === 0, unexpected.join(' | '))
    check(`[${engine}]   no console line holds one`, consoleLines.every(l => leaks(l).length === 0), consoleLines.filter(l => leaks(l).length).join(' | '))

    // Guard: a same-document change the page didn't make, by another script
    // or the visitor, is cancelled and drops everything decrypted.
    const before = page.url()
    const clean = new URL(before)
    clean.hash = ''
    const historyLength = await page.evaluate(() => history.length)
    await page.evaluate(() => { history.replaceState(null, '', '#/elsewhere') })
    await page.waitForFunction(() => /new tab/.test(document.getElementById('rd-e2e-msg').textContent), null, { timeout: 5000 }).catch(() => {})
    const after = await page.evaluate(() => ({ href: location.href, msg: document.getElementById('rd-e2e-msg').textContent, left: document.querySelectorAll('.rd-e2e-view, .rd-line').length, historyLength: history.length }))
    check(`[${engine}] browsing: the guard refuses an address it didn't write, clears the route and asks for a new tab`, /new tab/.test(after.msg) && after.href === clean.href && after.historyLength === historyLength, `${before} -> ${after.href}: ${after.msg}`)
    check(`[${engine}]   and nothing decrypted stays on the page`, after.left === 0, String(after.left))

    // Reload the cleared address and reopen the file through the page's own
    // links (another same-document goto would correctly trip the guard).
    // Then objects the page didn't get as
    // stored. A changed ciphertext byte (an attacker with the server's
    // storage) shows that file's integrity failure and nothing of it, while
    // the authentic manifest still lists. The uniform miss the server gives
    // once access ends (revoked, expired, older versions closed: see
    // TestE2EBrowsePage) stops the next in-page step and drops every view.
    await page.reload()
    await page.locator('.rd-files a', { hasText: 'src/' }).click()
    await page.locator('.rd-files a', { hasText: 'main.go' }).click()
    await page.locator('.rd-line').first().waitFor({ timeout: 10000 })
    await page.route('**/__redrop/v/**', async route => {
      const res = await route.fetch()
      const body = await res.body()
      if (!new URL(route.request().url()).pathname.endsWith('/manifest')) body[body.length - 1] ^= 1
      await route.fulfill({ response: res, body })
    })
    await page.locator('.rd-crumbs a').first().click()
    const readme = page.locator('.rd-readme')
    await readme.getByText('failed its integrity check').waitFor({ timeout: 10000 }).catch(() => {})
    const tampered = await readme.innerText().catch(() => '')
    check(`[${engine}] browsing: a tampered object shows its integrity failure and nothing of it`, /failed its integrity check/.test(tampered) && !tampered.includes('Readme heading 4419') && (await page.locator('.rd-files').count()) === 1, tampered)
    await page.unroute('**/__redrop/v/**')
    await page.route('**/__redrop/v/**', route => route.fulfill({ status: 404, body: '' }))
    await page.locator('.rd-files a', { hasText: 'src/' }).click()
    await page.waitForFunction(() => !document.getElementById('rd-e2e-msg').hidden, null, { timeout: 10000 }).catch(() => {})
    const ended = await page.evaluate(() => ({ msg: document.getElementById('rd-e2e-msg').textContent, left: document.querySelectorAll('.rd-e2e-view').length, text: document.body.innerText, title: document.title, href: location.href }))
    check(`[${engine}] browsing: access that ended stops in-page navigation and drops every view`, /doesn't exist/.test(ended.msg) && ended.left === 0 && ended.href === clean.href && leaks(ended.text + ended.title).length === 0 && !/README\.md|src\//.test(ended.text), `${ended.msg} ${ended.left} ${ended.title}`)
    await page.unroute('**/__redrop/v/**')
  } finally { await ctx.close() }
}

const summary = []
try {
  for (const engine of (process.env.REDROP_BROWSERS || 'chromium,firefox,webkit').split(',')) {
    assert.ok(engines[engine], `unknown browser ${engine}`)
    const browser = await engines[engine].launch(launchOptions(engine))
    try {
      await noScript(browser, engine)
      await failedEntry(browser, engine)
      await damagedIntake(browser, engine)
      await storageFailure(browser, engine)
      const opened = await guard(browser, engine)
      if (opened) await browsing(browser, engine)
      summary.push(`${engine}: ${opened ? 'opened, guard checked' : 'refused to open (fail closed)'}`)
    } finally { await browser.close() }
  }
  // Chromium is the reference engine: it must open the page.
  if (!process.env.REDROP_BROWSERS || process.env.REDROP_BROWSERS.includes('chromium')) {
    check('Chromium opens the encrypted page', summary.some(s => s.startsWith('chromium: opened')), summary.join('; '))
  }
} catch (e) {
  check('the browser run', false, e && e.stack ? e.stack : String(e))
} finally {
  inTime()
}
console.log(summary.join('\n'))
report.finish()
