import { randomBytes } from 'node:crypto'
import type { Page } from '@playwright/test'
import type { ApiArtifact } from '../helpers/api'
import { isArtifactUrl } from '../helpers/env'
import { expect, test, writeFile } from '../helpers/fixtures'
import { trackSecret } from '../helpers/secrets'
import { readState, type UpgradeState } from '../helpers/state'

// The end-to-end encrypted viewer in Firefox and WebKit (the "firefox" and
// "webkit" projects of the upgrade profile, after the upgrade checks), on
// loopback: *.usercontent.localhost is a secure context in every engine, so
// WebCrypto and the service worker run over plain HTTP with no certificate
// exceptions. The suite never sets ignoreHTTPSErrors.
//
// Each link opens in a new page that starts at about:blank: Playwright
// 1.65's WebKit asserts when one page navigates cross-site into a page that
// sends Cross-Origin-Opener-Policy, such as the intake page
// (microsoft/playwright#44254).
test.describe.configure({ mode: 'serial' })

async function decrypts(page: Page, link: string, text: string): Promise<void> {
  await page.goto(link)
  await page.locator('#rd-intake-open').click()
  await page.waitForURL((u) => isArtifactUrl(u))
  await expect(page.frameLocator('#rd-frame').locator('body')).toContainText(text, { timeout: 30_000 })
  // WebCrypto runs only in a secure context; this engine treats the artifact origin as one.
  expect(await page.evaluate(() => window.isSecureContext)).toBe(true)
}

test('a file shared with --e2e on the candidate decrypts in this browser', async ({ browser, browserName, cli, dir }) => {
  const plaintext = trackSecret(`e2e plaintext (${browserName})`, `CROSS-${browserName.toUpperCase()}-${randomBytes(8).toString('hex')}`)
  const shared = await cli.json<ApiArtifact>(['share', writeFile(dir, 'secret.txt', `${plaintext}\n`), '--e2e'])
  expect(shared.e2e).toBe(true)
  trackSecret(`e2e link key (${browserName})`, new URL(shared.url).hash.replace(/^#k=/, ''))

  const context = await browser.newContext()
  await decrypts(await context.newPage(), shared.url, plaintext)
  await context.close()
})

test('the file encrypted before the upgrade decrypts in this browser', async ({ browser }) => {
  const { encrypted } = readState<UpgradeState>('upgrade')
  const context = await browser.newContext()
  await decrypts(await context.newPage(), encrypted.url, encrypted.marker)
  await context.close()
})
