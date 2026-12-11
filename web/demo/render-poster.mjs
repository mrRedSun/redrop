// Regenerate the checked-in PNG from the readable SVG using our browser policy.
import { chromium } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { launchOptions } from '../scripts/browser-launch.ts'

const poster = new URL('../../scripts/demo/content/poster.svg', import.meta.url)
const output = fileURLToPath(
  new URL('../../scripts/demo/content/poster.png', import.meta.url),
)
const browser = await chromium.launch(launchOptions('chromium'))
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 760 },
    deviceScaleFactor: 1,
  })
  await page.goto(poster.href)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: output, animations: 'disabled' })
} finally {
  await browser.close()
}
