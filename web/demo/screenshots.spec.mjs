// Real application pages, real seeded artifacts. Run via scripts/demo.sh.
import { readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect } from '@playwright/test'
import { fixtureHosts } from '../scripts/browser-harness.mjs'

const demo = JSON.parse(await readFile(process.env.REDROP_DEMO_FIXTURE, 'utf8'))
const images = fileURLToPath(new URL('../../docs/images/', import.meta.url))
const capture = process.env.REDROP_DEMO_CAPTURE === '1'
const a = demo.artifacts

async function session(context, username = 'demo-gardener') {
  await context.clearCookies()
  await context.addCookies(demo.sessions[username].split('; ').map(cookie => {
    const at = cookie.indexOf('=')
    return { name: cookie.slice(0, at), value: cookie.slice(at + 1), url: demo.app, httpOnly: true, sameSite: 'Lax' }
  }))
}
async function shot(page, name, options = {}) {
  // Screenshots never include browser chrome, credentials, API responses or keys.
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('body')).not.toContainText('Something went wrong')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  if (capture) {
    await mkdir(images, { recursive: true })
    await page.screenshot({ path: path.join(images, name + '.png'), animations: 'disabled', ...options })
  }
}
async function detail(page, tab) {
  await page.goto(`${demo.app}/artifacts/${a.report.id}`)
  await expect(page.getByRole('heading', { name: 'Spring garden review' })).toBeVisible()
  await page.getByRole('tab', { name: tab }).click()
}

test.beforeEach(async ({ context, page }) => {
  const local = fixtureHosts(demo.app)
  await context.route('**/*', route => local(route.request().url()) ? route.continue() : route.abort('blockedbyclient'))
  await page.clock.setFixedTime(new Date(demo.clock))
  await session(context)
})

test('login and real credential submission', async ({ page, context }) => {
  await context.clearCookies()
  await page.setViewportSize({ width: 1000, height: 600 })
  await page.goto(demo.app + '/login')
  await expect(page.getByLabel('Username')).toBeVisible()
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'password')
  await shot(page, 'login')
  await page.getByLabel('Username').fill('demo-gardener')
  await page.getByLabel('Password', { exact: true }).fill(demo.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Artifacts', exact: true })).toBeVisible()
})

for (const theme of ['light', 'dark']) test(`artifacts list / ${theme}`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: theme })
  await page.goto(demo.app + '/artifacts')
  await expect(page.getByRole('link', { name: 'Spring garden review', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Private committee notes' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Winter planning / expired' })).toBeVisible()
  await expect(page.locator('html')).toHaveClass(new RegExp(theme))
  await shot(page, 'artifacts-' + theme, { fullPage: true })
})

test('versions and public change notes', async ({ page }) => {
  await detail(page, 'Versions (3)')
  await expect(page.getByText('Clarify the evening-session experiment')).toBeVisible()
  await expect(page.getByText('Add the monthly visit breakdown')).toBeVisible()
  await shot(page, 'versions')
})

test('artifact settings', async ({ page }) => {
  await detail(page, 'Settings')
  await expect(page.getByText('Viewer feedback', { exact: true })).toBeVisible()
  await shot(page, 'settings', { fullPage: true })
})

test('access log contains real visits and fictional client networks', async ({ page }) => {
  await detail(page, 'Access log')
  await expect(page.getByRole('columnheader', { name: 'Outcome' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'view', exact: true }).first()).toBeVisible()
  await shot(page, 'access-log')
})

test('owner feedback', async ({ page }) => {
  await detail(page, 'Feedback')
  await expect(page.getByText('The welcome sheet is ready to print.', { exact: false })).toBeVisible()
  await expect(page.getByText('Demo reviewer', { exact: true })).toBeVisible()
  await shot(page, 'feedback', { fullPage: true })
})

test('viewer frame and info panel', async ({ page }) => {
  await page.goto(a.report.url)
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Small changes. More time outside.' })).toBeVisible()
  await page.locator('.rd-i').click()
  await expect(page.locator('#rd-info')).toBeVisible()
  await expect(page.locator('#rd-info')).toContainText('Clarify the evening-session experiment')
  await shot(page, 'viewer')
})

test('code browser with highlighted source', async ({ page }) => {
  await page.goto(a.code.url + '__redrop/browse/main.go#L20-L24')
  await expect(page.locator('#rd-code .rd-tok-keyword').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy file', exact: true })).toBeVisible()
  await expect(page.locator('.rd-line[data-selected]')).toHaveCount(5)
  await shot(page, 'code')
})

test('media player loads and plays the generated audio', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  await page.goto(a.media.url)
  await expect(page.locator('.rd-controls')).toBeVisible()
  await expect.poll(() => page.locator('audio').evaluate(audio => audio.readyState)).toBeGreaterThanOrEqual(1)
  await page.locator('.rd-controls button[aria-label="Play"]').click()
  await expect(page.locator('.rd-controls button[aria-label="Pause"]')).toBeVisible()
  await page.locator('.rd-controls button[aria-label="Pause"]').click()
  await page.locator('audio').evaluate(audio => { audio.currentTime = 0 })
  await shot(page, 'media')
})

test('password gate denies access until the password is supplied', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 600 })
  await page.goto(a.password.url)
  await expect(page.locator('input[type=password]')).toBeVisible()
  await shot(page, 'password')
  await page.locator('input[type=password]').fill('garden-review')
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'A garden that works for everyone' })).toBeVisible()
})

test('encrypted share intake opens the decrypted document', async ({ page }) => {
  // The CLI's full link lives only in the private temporary fixture file.
  await page.setViewportSize({ width: 1000, height: 600 })
  await page.goto(a.e2e.url)
  await expect(page.getByRole('button', { name: 'Open the page', exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('')
  await shot(page, 'e2e')
  await page.getByRole('button', { name: 'Open the page', exact: true }).click()
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'A garden that works for everyone' })).toBeVisible({ timeout: 20000 })
})

test('Markdown document is rendered by the CLI', async ({ page }) => {
  await page.goto(a.markdown.url)
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'A garden that works for everyone' })).toBeVisible()
  await shot(page, 'markdown')
})

test('image preview', async ({ page }) => {
  await page.goto(a.image.url)
  await expect(page.locator('[data-file-viewer] img')).toBeVisible()
  await expect.poll(() => page.locator('[data-file-viewer] img').evaluate(img => img.naturalWidth)).toBe(1200)
  await shot(page, 'image')
})

test('phone-width viewer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(a.report.url)
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Small changes. More time outside.' })).toBeVisible()
  await expect(page.locator('.rd-i')).toBeVisible()
  await shot(page, 'phone')
})

test('CLI transcript from a real share command', async ({ page }) => {
  expect(demo.transcript).toMatch(/url:\s+http:\/\//)
  expect(demo.transcript).not.toContain('rdp_')
  const escaped = demo.transcript.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>CLI demo transcript</title><style>body{margin:0;background:#161a18;color:#edf1e9;font:17px/1.85 ui-monospace,monospace;padding:55px}main{border:1px solid #3b443e;border-radius:12px;background:#202620;overflow:hidden}header{padding:14px 24px;border-bottom:1px solid #3b443e;color:#b7c3b6;font:13px system-ui}pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:20px 26px;margin:0}footer{font:13px system-ui;color:#b7c3b6;margin-top:18px}</style></head><body><main><header>redrop · Real CLI output from the isolated demo</header><pre>${escaped}</pre></main><footer>Fictional content. The local demo link is temporary.</footer></body></html>`)
  await expect(page.locator('pre')).toContainText(/url:\s+http:\/\//)
  await shot(page, 'cli')
})

test('admin overview', async ({ page, context }) => {
  await session(context, 'demo-admin')
  await page.setViewportSize({ width: 1280, height: 420 })
  await page.goto(demo.app + '/admin')
  await expect(page.getByText('Users', { exact: true }).last()).toBeVisible()
  await expect(page.getByText('Blob storage', { exact: true })).toBeVisible()
  await shot(page, 'admin')
})

test('admin abuse reports queue', async ({ page, context }) => {
  await session(context, 'demo-admin')
  await page.goto(demo.app + '/admin/reports')
  await expect(page.getByText('Visitor report', { exact: true })).toBeVisible()
  await expect(page.getByText('Fictional moderation exercise:', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Revoke artifact', exact: true })).toBeVisible()
  await shot(page, 'admin-reports')
})

test('site navigation, PDF preview and seeded token names', async ({ page }) => {
  await page.goto(a.site.url)
  await page.frameLocator('iframe').getByRole('link', { name: 'Plan your first visit' }).click()
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Start with a Saturday.' })).toBeVisible()
  await page.goto(a.pdf.url)
  await expect(page.getByRole('heading', { name: 'spring-review.pdf' })).toBeVisible()
  await expect(page.locator('.preview iframe')).toHaveAttribute('title', 'spring-review.pdf')
  await page.goto(demo.app + '/tokens')
  await expect(page.getByText('Garden notebook agent', { exact: true })).toBeVisible()
  await expect(page.getByText('Weekly report job', { exact: true })).toBeVisible()
})

test('limited visits have a gate and expired links reveal no content', async ({ page }) => {
  await page.goto(a.limited.url)
  await expect(page.getByRole('button', { name: 'Open', exact: true })).toBeVisible()
  await expect(page.locator('[data-file-viewer]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.locator('[data-file-viewer] img')).toBeVisible()
  const response = await page.goto(a.expired.url)
  expect(response.status()).toBe(404)
  await expect(page.getByText('Not found', { exact: true })).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
})

test('dashboard drag-and-drop upload / capture after feat/web-upload merges', async ({ page }) => {
  await page.goto(demo.app + '/artifacts')
  await expect(page.getByRole('heading', { name: 'Artifacts', exact: true })).toBeVisible()
  // Contract for the future upload screen. A changed control name must update
  // this slot, not silently produce an empty screenshot.
  const upload = page.getByRole('button', { name: /upload/i }).first()
  test.skip(await upload.count() === 0, 'Dashboard upload is not on main yet. Re-run after feat/web-upload merges.')
  await upload.click()
  await expect(page.locator('input[type=file]')).toBeAttached()
  await expect(page.getByText(/drag.*drop|drop.*files/i).first()).toBeVisible()
  await shot(page, 'dashboard-upload')
})
