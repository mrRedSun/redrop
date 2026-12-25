import type { Page } from '@playwright/test'
import type { ApiArtifact } from '../helpers/api'
import { apexUrl, appOrigin } from '../helpers/env'
import { expect, test, writeFile } from '../helpers/fixtures'

// The product landing page on the content apex (REDROP_MARKETING_PAGE), the
// way a visitor reaches it: https://usercontent.test through Caddy.

/** Console errors, page errors, failed requests and CSP violations seen on a page. */
function watchProblems(page: Page): () => string[] {
  const problems: string[] = []
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`))
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`))
  page.on('response', (r) => r.status() >= 400 && problems.push(`HTTP ${r.status()}: ${r.url()}`))
  void page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`))
  })
  return () => problems
}

test('the landing page renders over TLS, hydrates its islands lazily, and logs nothing wrong', async ({ page }) => {
  const problems = watchProblems(page)
  await page.goto(`${apexUrl}/`)
  await expect(page.getByRole('link', { name: 'redrop home' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Project' }).getByRole('link', { name: 'Report abuse' })).toHaveAttribute('href', `${appOrigin}/report`)

  // Islands are server-rendered fallbacks until they scroll near the viewport.
  const islands = page.locator('[data-mk-island]')
  expect(await islands.count()).toBeGreaterThanOrEqual(3)
  for (const island of await islands.all()) {
    await island.scrollIntoViewIfNeeded()
    await expect(island).toHaveAttribute('data-mk-mounted', '')
  }
  await expect(page.locator('[data-mk-island="review"] .mk-fallback')).toHaveCount(0)

  expect(problems()).toEqual([])
})

test('the light and dark toggle switches the page theme and back', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto(`${apexUrl}/`)
  const toggle = page.getByRole('button', { name: 'Switch between light and dark' })
  await expect(toggle).toBeVisible()
  const html = page.locator('html')
  const background = () => page.locator('body').evaluate((b) => getComputedStyle(b).backgroundColor)
  const light = await background()
  await toggle.click()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  const dark = await background()
  expect(dark).not.toBe(light)
  await toggle.click()
  await expect(html).toHaveAttribute('data-theme', 'light')
  expect(await background()).toBe(light)
})

test('robots.txt lets crawlers read the apex and nothing else, and artifact hosts say noindex', async ({ page, cli, dir }) => {
  const apex = await page.request.get(`${apexUrl}/robots.txt`)
  expect(apex.status()).toBe(200)
  const rules = await apex.text()
  expect(rules).toContain('Allow: /$')
  expect(rules.trim().split('\n').at(-1)).toBe('Disallow: /')
  // The landing page itself carries no noindex header.
  const home = await page.request.get(`${apexUrl}/`)
  expect(home.headers()['x-robots-tag']).toBeUndefined()

  const shared = await cli.json<ApiArtifact>(['share', writeFile(dir, 'hidden.html', '<!doctype html><title>Hidden</title><p>hidden</p>')])
  const host = new URL(shared.url).origin
  const artifactRobots = await page.request.get(`${host}/robots.txt`)
  expect(await artifactRobots.text()).toBe('User-agent: *\nDisallow: /\n')
  const artifact = await page.request.get(shared.url, { headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' } })
  expect(artifact.status()).toBe(200)
  expect(artifact.headers()['x-robots-tag']).toMatch(/noindex/)
})
