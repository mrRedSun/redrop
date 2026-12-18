// Light/dark, JS/no-JS screenshots of the dashboard's login and the pages the
// production content handler serves for TestThemeBrowser's fixture, with the
// real embedded assets and CSP.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect } from '@playwright/test'
import { fixtureHosts, localContext, watchCSP } from './browser-harness.mjs'
import { cssColor, oklchCSS } from './gen-tokens.mjs'

const tokens = JSON.parse(await readFile(new URL('../packages/design/specs/tokens.json', import.meta.url), 'utf8'))
const FIXTURES = ['login', 'gate', 'text', 'image', 'audio', 'frame']
const WIDTHS = [1280, 320]
const NARROW_SKIPPED = ['login', 'frame']

// The URL of each fixture: the login on the app (control) origin, the others
// published artifacts on their own hosts.
function fixtureURL(urls, name) {
  const artifact = { gate: 'gated', frame: 'site' }[name] ?? name
  return name === 'login' ? urls.control + '/login' : urls[artifact]
}

// The surface whose background shows the card or panel token. The dashboard
// (login) uses its shadcn/ui theme, the other pages the shared tokens.
function surfaceOf(name, js) {
  if (name === 'frame') return { selector: '.rd-panel', role: 'popover' }
  if (name === 'login') return js ? { selector: '[data-slot=card]', role: 'card' } : { selector: 'body', role: 'background' }
  return { selector: '.rd-card', role: 'card' }
}

// Page-specific behaviour that must work before a screenshot is useful.
async function exercise(page, name, js, width) {
  const evaluate = expression => page.evaluate(expression)
  const waitFor = expression => expect.poll(() => evaluate(expression), { timeout: 10000, message: expression }).toBeTruthy()
  if (name === 'login') await waitFor(js ? `!!document.querySelector('input[type=password]')` : `!!document.querySelector('noscript')`)
  if (name === 'audio') {
    await waitFor(`document.querySelector('audio')?.readyState >= 1`)
    if (js) await waitFor(`!!document.querySelector('.rd-controls')`)
    else assert.equal(await evaluate(`document.querySelector('audio').controls`), true, 'native audio fallback')
  }
  if (name === 'image' && js) {
    await page.locator('.rd-size-options button').nth(1).click()
    assert.equal(await evaluate(`document.querySelector('[data-file-viewer]').dataset.mediaMode`), 'actual', 'image actual-size mode')
    await page.locator('.rd-size-options button').first().click()
  }
  if (width === 320 && ['image', 'audio'].includes(name)) {
    assert.equal(await evaluate(`getComputedStyle(document.body).paddingLeft`), '16px', 'mobile media inset')
  }
  if (name === 'frame') {
    await waitFor(`document.querySelector('iframe')?.contentDocument?.readyState === 'complete'`)
    assert.equal(await evaluate(`document.querySelector('iframe').contentDocument.styleSheets.length`), 0, 'no styles enter artifact')
    await page.locator('.rd-i').click()
    await waitFor(`document.getElementById('rd-info').matches(':popover-open')`)
  }
}

// Generated token values reach the rendered page, and an explicit theme
// overrides the system one on redrop-owned pages.
async function assertTheme(page, name, theme, js, width) {
  const evaluate = expression => page.evaluate(expression)
  const foreground = await evaluate(`getComputedStyle(document.documentElement).getPropertyValue('--rd-foreground').trim()`)
  assert.equal(foreground, cssColor(tokens.colors[tokens.themes[theme].foreground]), `${name} ${theme} foreground`)
  const { selector, role } = surfaceOf(name, js)
  const { dashboard } = tokens
  const expected = name === 'login'
    ? oklchCSS(dashboard.colors[dashboard.themes[theme][role]])
    : `rgb(${tokens.colors[tokens.themes[theme][role]].join(', ')})`
  assert.equal(await evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).backgroundColor`), expected, `${name} ${theme} ${role}`)
  assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true, `${name} ${width} overflow`)
  if (name === 'gate') {
    const other = theme === 'dark' ? 'light' : 'dark'
    await evaluate(`document.documentElement.dataset.theme = '${other}'`)
    assert.equal(await evaluate(`getComputedStyle(document.documentElement).colorScheme`), other)
    await evaluate(`delete document.documentElement.dataset.theme`)
  }
  return foreground
}

// screenshots writes one PNG per fixture, theme, JS setting and width, and
// returns their summary. Pages must report no CSP violation.
export async function screenshots(browser, urls, output) {
  const summary = []
  for (const theme of ['light', 'dark']) {
    for (const js of [true, false]) {
      const context = await localContext(browser, fixtureHosts(urls.control), { colorScheme: theme, javaScriptEnabled: js })
      try {
        const page = await context.newPage()
        const violations = watchCSP(page)
        for (const width of WIDTHS) {
          for (const name of FIXTURES) {
            if (width === 320 && NARROW_SKIPPED.includes(name)) continue
            await page.setViewportSize({ width, height: 800 })
            await page.goto(fixtureURL(urls, name), { waitUntil: 'load' })
            await exercise(page, name, js, width)
            const foreground = await assertTheme(page, name, theme, js, width)
            const file = `${name}-${theme}-${js ? 'js' : 'no-js'}-${width}.png`
            await page.screenshot({ path: path.join(output, file), animations: 'disabled' })
            summary.push({ file, foreground })
          }
        }
        assert.deepEqual(violations, [], `${theme} ${js ? 'JS' : 'no-JS'} pages violate their CSP`)
      } finally { await context.close() }
    }
  }
  return summary
}
