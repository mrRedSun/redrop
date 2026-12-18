// The review page in Chromium against the real server (internal/app
// TestReviewBrowser starts it and passes a JSON file of links): the
// embedded share build under the page's strict policy, the HTTP transport,
// and the reviewer's flow at desktop and phone sizes, set in Doc Sans and Doc Mono. It also checks that a
// second tab gets the stale-state message, that a revoked link stops
// writes, and the no-JavaScript fallback. Any policy violation, page error
// or unexpected console error fails it. The Go test then checks the events
// the publisher reads.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { launchOptions } from './browser-launch.ts'

interface Links {
  readonly desktop: string
  readonly phone: string
  readonly revoked: string
  readonly control: string
}

const links = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Links
// REVIEW_SHOTS=<dir> keeps a screenshot of each step for a human to look at.
const shots = process.env.REVIEW_SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
const DESKTOP = { viewport: { width: 1280, height: 900 } }
const EVENTS = '/__redrop/review/events'

interface Watched {
  readonly page: Page
  /** Console errors and page errors, except the HTTP statuses this tab expects. */
  readonly errors: string[]
}

/** A tab that records policy violations and errors. expected lists HTTP statuses its requests may fail with. */
async function open(context: BrowserContext, url: string, expected: number[] = []): Promise<Watched> {
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  const allowed = expected.map(status => `the server responded with a status of ${status}`)
  page.on('pageerror', error => errors.push(`page error: ${error.message}`))
  page.on('console', message => {
    if (message.type() === 'error' && !allowed.some(text => message.text().includes(text))) errors.push(`console: ${message.text()}`)
  })
  await page.addInitScript(() => {
    const seen: string[] = []
    Object.defineProperty(window, '__violations', { value: seen })
    document.addEventListener('securitypolicyviolation', event => seen.push(`${event.violatedDirective} ${event.blockedURI}`))
  })
  await page.goto(url)
  await page.getByRole('heading', { level: 1 }).first().waitFor()
  return { page, errors }
}

async function clean({ page, errors }: Watched, name: string): Promise<void> {
  const violations = await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations)
  assert.deepEqual(violations, [], `${name}: policy violations`)
  assert.deepEqual(errors, [], `${name}: errors`)
}

/** Text and code are set in the share build's Doc Sans and Doc Mono, loaded under the page policy. */
async function usesDocFonts(page: Page, label: string): Promise<void> {
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready
    const family = (selector: string) => getComputedStyle(document.querySelector(selector)!).fontFamily
    return {
      body: family('body'),
      code: family('table [class^="syntax-"]'),
      loaded: [...document.fonts].filter(face => face.status === 'loaded').map(face => face.family.replaceAll('"', '')).sort(),
    }
  })
  assert.match(fonts.body, /^"Doc Sans",/, `${label}: body font`)
  assert.match(fonts.code, /^"Doc Mono",/, `${label}: code font`)
  // The italic face loads only where italic text shows (highlighted comments).
  assert.deepEqual([...new Set(fonts.loaded)], ['Doc Mono', 'Doc Sans'], `${label}: loaded fonts`)
}

async function shot(page: Page, name: string): Promise<void> {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: false })
}

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

/** Runs action and waits until the server commits the event it sends. */
async function committed(page: Page, action: () => Promise<unknown>): Promise<void> {
  await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === EVENTS && response.status() === 201),
    action(),
  ])
}

/** The first stop of the sample guide: name, an option, a line comment, a verdict. */
async function respond(page: Page, label: string, touch: boolean): Promise<void> {
  await page.getByRole('button', { name: 'Start review' }).click()
  await page.getByText('Sent responses go to the publisher right away. The server operator can read this review.').waitFor()
  await page.getByLabel(/Your name/).fill('Pat')
  const option = page.getByRole('radio').first()
  await committed(page, () => (touch ? page.locator('.option-card').first().tap() : option.check()))
  assert.ok(await option.isChecked())
  // Guide Markdown and highlighted code come from the share build's workers.
  await page.locator('.review-prose li').first().waitFor()
  await page.locator('table [class^="syntax-"]').first().waitFor()
  await usesDocFonts(page, label)
  const gutter = page.getByRole('button', { name: /^Comment on / }).first()
  if (touch) await gutter.tap()
  else await gutter.click()
  await page.getByPlaceholder('Leave a comment for the author').fill(`Check this line (${label}).`)
  await committed(page, () => page.getByRole('button', { name: 'Comment', exact: true }).click())
  await page.getByText(`Check this line (${label}).`, { exact: true }).waitFor()
  await committed(page, () => page.getByRole('button', { name: 'Looks good', exact: true }).first().click())
  assert.ok(await fits(page), `${label}: no sideways scrolling`)
  await shot(page, `${label}-stop`)
}

async function finish(page: Page, label: string): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: /Finish/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('The server operator can read this review.', { exact: false }).waitFor()
  await dialog.getByLabel('Approve').check()
  await dialog.getByLabel(/Summary/).fill('Ship it.')
  await shot(page, `${label}-finish`)
  await committed(page, () => dialog.getByRole('button', { name: 'Submit review' }).click())
  await page.getByRole('heading', { name: 'Review complete' }).waitFor()
  assert.equal(await page.getByRole('banner').getByRole('button', { name: /Finish/ }).count(), 0)
  assert.ok(await fits(page), `${label}: no sideways scrolling when finished`)
  await shot(page, `${label}-finished`)
}

async function desktopWithStaleTab(browser: Browser): Promise<void> {
  const context = await browser.newContext(DESKTOP)
  const first = await open(context, links.desktop)
  // A second tab on the same round, loaded before the first one responds.
  const second = await open(context, links.desktop, [409])
  await second.page.getByRole('button', { name: 'Start review' }).click()
  await respond(first.page, 'desktop', false)
  // The second tab decided on an older state: the server refuses it as stale.
  await Promise.all([
    second.page.waitForResponse(response => new URL(response.url()).pathname === EVENTS && response.status() === 409),
    second.page.getByRole('button', { name: 'Needs changes', exact: true }).first().click(),
  ])
  await second.page.getByRole('banner').getByText('Another person or tab changed this review.').waitFor()
  await second.page.getByRole('button', { name: 'Retry' }).waitFor()
  // Reloaded, it shows the first tab's answer.
  assert.ok(await second.page.getByRole('radio').first().isChecked())
  await shot(second.page, 'desktop-stale')
  await clean(second, 'stale tab')
  await second.page.close()
  await finish(first.page, 'desktop')
  await clean(first, 'desktop')
  await context.close()
}

async function phone(browser: Browser): Promise<void> {
  const context = await browser.newContext(PHONE)
  const tab = await open(context, links.phone)
  assert.ok(await fits(tab.page), 'phone overview fits')
  await shot(tab.page, 'phone-overview')
  await respond(tab.page, 'phone', true)
  await finish(tab.page, 'phone')
  await clean(tab, 'phone')
  await context.close()
}

async function revoked(browser: Browser): Promise<void> {
  const context = await browser.newContext(DESKTOP)
  // The answer is refused with the generic 405, and the reload after it too.
  const tab = await open(context, links.revoked, [405])
  await tab.page.getByRole('button', { name: 'Start review' }).click()
  const response = await fetch(`${links.control}/revoke`, { method: 'POST' })
  assert.equal(response.status, 200, await response.text())
  await Promise.all([
    tab.page.waitForResponse(answer => new URL(answer.url()).pathname === EVENTS && answer.status() === 405),
    tab.page.getByRole('radio').first().check(),
  ])
  const alert = tab.page.getByRole('alert').filter({ hasText: 'This review no longer takes responses.' })
  await alert.getByText('This review link was revoked, expired or deleted.', { exact: false }).waitFor()
  assert.ok(await tab.page.getByRole('radio').first().isDisabled(), 'the page is read-only once closed')
  await shot(tab.page, 'revoked')
  await clean(tab, 'revoked')
  await context.close()
}

async function withoutJavaScript(browser: Browser): Promise<void> {
  const context = await browser.newContext({ ...DESKTOP, javaScriptEnabled: false })
  const page = await context.newPage()
  await page.goto(links.desktop)
  await page.getByText('The review page needs JavaScript.', { exact: false }).waitFor()
  for (const [name, type] of [['guide.json', 'application/json'], ['change.diff', 'text/plain; charset=utf-8']]) {
    const href = await page.getByRole('link', { name }).getAttribute('href')
    assert.equal(href, `/${name}?redrop-version=1`)
    const file = await context.request.get(new URL(href!, links.desktop).href)
    assert.equal(file.status(), 200)
    assert.equal(file.headers()['content-type'], type)
  }
  await context.close()
}

const browser = await chromium.launch(launchOptions('chromium'))
try {
  await withoutJavaScript(browser)
  await desktopWithStaleTab(browser)
  await phone(browser)
  await revoked(browser)
  console.log('review page: desktop, phone, stale tab, revoked link and no-JavaScript fallback passed')
} finally {
  await browser.close()
}
