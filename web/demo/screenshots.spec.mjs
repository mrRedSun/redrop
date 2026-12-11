// Real application pages, real seeded artifacts. Run via scripts/demo.sh.
import { readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect } from '@playwright/test'
import { fixtureHosts } from '../scripts/browser-harness.mjs'
import { transcriptPage } from './transcript.mjs'

const demo = JSON.parse(await readFile(process.env.REDROP_DEMO_FIXTURE, 'utf8'))
const images = fileURLToPath(new URL('../../docs/images/', import.meta.url))
const capture = process.env.REDROP_DEMO_CAPTURE === '1'
const artifacts = demo.artifacts

async function session(context, username = 'demo-gardener') {
  await context.clearCookies()
  await context.addCookies(
    demo.sessions[username].split('; ').map((cookie) => {
      const separator = cookie.indexOf('=')
      return {
        name: cookie.slice(0, separator),
        value: cookie.slice(separator + 1),
        url: demo.app,
        httpOnly: true,
        sameSite: 'Lax',
      }
    }),
  )
}
async function shot(page, name, { bottom, region, fullPage, ...options } = {}) {
  // Screenshots never include browser chrome, credentials, API responses or keys.
  await page.evaluate(async () => {
    await document.fonts.ready
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur()
  })
  await page.mouse.move(0, 0)
  await expect(page.locator('body')).not.toContainText('Something went wrong')
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  if (fullPage) {
    // Grow the viewport to the page instead of Playwright's fullPage, which
    // keeps fixed elements such as the dashboard sidebar at viewport height.
    const height = await page.evaluate(
      () => document.documentElement.scrollHeight,
    )
    await page.setViewportSize({ width: page.viewportSize().width, height })
  }
  if (bottom || region) {
    const bounds = await (bottom ?? region).boundingBox()
    expect(bounds).not.toBeNull()
    const viewport = page.viewportSize()
    const left = region ? Math.max(0, bounds.x - 24) : 0
    const top = region ? Math.max(0, bounds.y - 16) : 0
    options.clip = {
      x: left,
      y: top,
      width: region
        ? Math.min(viewport.width, bounds.x + bounds.width + 24) - left
        : viewport.width,
      height:
        Math.min(
          viewport.height,
          bounds.y + bounds.height + (region ? 16 : 32),
        ) - top,
    }
  }
  if (capture) {
    await mkdir(images, { recursive: true })
    await page.screenshot({
      path: path.join(images, name + '.png'),
      animations: 'disabled',
      ...options,
    })
  }
}
async function detail(page, tab) {
  await page.goto(`${demo.app}/artifacts/${artifacts.report.id}`)
  await expect(
    page.getByRole('heading', { name: 'Spring garden review' }),
  ).toBeVisible()
  await page.getByRole('tab', { name: tab }).click()
}

test.beforeEach(async ({ context, page }) => {
  const local = fixtureHosts(demo.app)
  await context.route('**/*', (route) =>
    local(route.request().url())
      ? route.continue()
      : route.abort('blockedbyclient'),
  )
  await page.clock.setFixedTime(new Date(demo.clock))
  await session(context)
})

test('login and real credential submission', async ({ page, context }) => {
  await context.clearCookies()
  await page.setViewportSize({ width: 1000, height: 600 })
  await page.goto(demo.app + '/login')
  await expect(page.getByLabel('Username')).toBeVisible()
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute(
    'type',
    'password',
  )
  await shot(page, 'login')
  await page.getByLabel('Username').fill('demo-gardener')
  await page.getByLabel('Password', { exact: true }).fill(demo.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Artifacts', exact: true }),
  ).toBeVisible()
})

for (const theme of ['light', 'dark'])
  test(`artifacts list / ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.goto(demo.app + '/artifacts')
    await expect(
      page.getByRole('link', { name: 'Spring garden review', exact: true }),
    ).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'Private committee notes' }),
    ).toBeVisible()
    await expect(
      page.getByRole('link', { name: 'Winter planning / expired' }),
    ).toBeVisible()
    await expect(page.locator('html')).toHaveClass(new RegExp(theme))
    await expect(
      page.getByRole('group', {
        name: 'Drop files or a folder here to publish',
      }),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Choose folder' }),
    ).toBeVisible()
    await shot(page, 'artifacts-' + theme, { fullPage: true })
  })

test('versions and public change notes', async ({ page }) => {
  await detail(page, 'Versions (3)')
  await expect(
    page.getByText('Clarify the evening-session experiment'),
  ).toBeVisible()
  await expect(page.getByText('Add the monthly visit breakdown')).toBeVisible()
  await shot(page, 'versions', { fullPage: true })
})

test('artifact settings', async ({ page }) => {
  await detail(page, 'Settings')
  await expect(page.getByText('Viewer feedback', { exact: true })).toBeVisible()
  await shot(page, 'settings', { fullPage: true })
})

test('access log contains real visits and fictional client networks', async ({
  page,
}) => {
  await detail(page, 'Access log')
  await expect(
    page.getByRole('columnheader', { name: 'Outcome' }),
  ).toBeVisible()
  await expect(
    page.getByRole('cell', { name: 'view', exact: true }).first(),
  ).toBeVisible()
  await shot(page, 'access-log', { fullPage: true })
})

test('owner feedback', async ({ page }) => {
  await detail(page, 'Feedback')
  await expect(
    page.getByText('The welcome sheet is ready to print.', { exact: false }),
  ).toBeVisible()
  await expect(page.getByText('Demo reviewer', { exact: true })).toBeVisible()
  await shot(page, 'feedback', { fullPage: true })
})

test('viewer frame and info panel', async ({ page }) => {
  await page.goto(artifacts.report.url)
  await expect(
    page
      .frameLocator('iframe')
      .getByRole('heading', { name: 'Small changes. More time outside.' }),
  ).toBeVisible()
  await page.locator('.rd-i').click()
  await expect(page.locator('#rd-info')).toBeVisible()
  await expect(page.locator('#rd-info')).toContainText(
    'Clarify the evening-session experiment',
  )
  await shot(page, 'viewer')
})

test('code browser with highlighted source', async ({ page }) => {
  await page.goto(artifacts.code.url + '__redrop/browse/main.go#L20-L24')
  await expect(page.locator('#rd-code .rd-tok-keyword').first()).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Copy file', exact: true }),
  ).toBeVisible()
  await expect(page.locator('.rd-line[data-selected]')).toHaveCount(5)
  await shot(page, 'code')
})

test('media player loads and plays the generated audio', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  await page.goto(artifacts.media.url)
  await expect(page.locator('.rd-controls')).toBeVisible()
  await expect
    .poll(() => page.locator('audio').evaluate((audio) => audio.readyState))
    .toBeGreaterThanOrEqual(1)
  await page.locator('.rd-controls button[aria-label="Play"]').click()
  await expect(
    page.locator('.rd-controls button[aria-label="Pause"]'),
  ).toBeVisible()
  await page.locator('.rd-controls button[aria-label="Pause"]').click()
  await page.locator('audio').evaluate((audio) => {
    audio.currentTime = 0
  })
  await shot(page, 'media')
})

test('password gate denies access until the password is supplied', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 600 })
  await page.goto(artifacts.password.url)
  await expect(page.locator('input[type=password]')).toBeVisible()
  await shot(page, 'password')
  await page.locator('input[type=password]').fill('garden-review')
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(
    page
      .frameLocator('iframe')
      .getByRole('heading', { name: 'A garden that works for everyone' }),
  ).toBeVisible()
})

test('encrypted share intake opens the decrypted document', async ({
  page,
}) => {
  // The CLI's full link lives only in the private temporary fixture file.
  await page.setViewportSize({ width: 1000, height: 600 })
  await page.goto(artifacts.e2e.url)
  await expect(
    page.getByRole('button', { name: 'Open the page', exact: true }),
  ).toBeVisible()
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('')
  await shot(page, 'e2e', { region: page.locator('#rd-intake') })
  await page.getByRole('button', { name: 'Open the page', exact: true }).click()
  await expect(
    page
      .frameLocator('iframe')
      .getByRole('heading', { name: 'A garden that works for everyone' }),
  ).toBeVisible({ timeout: 20000 })
})

test('Markdown document is rendered by the CLI', async ({ page }) => {
  await page.goto(artifacts.markdown.url)
  await expect(
    page
      .frameLocator('iframe')
      .getByRole('heading', { name: 'A garden that works for everyone' }),
  ).toBeVisible()
  await shot(page, 'markdown')
})

test('image preview', async ({ page }) => {
  await page.goto(artifacts.image.url)
  await expect(page.locator('[data-file-viewer] img')).toBeVisible()
  await expect
    .poll(() =>
      page
        .locator('[data-file-viewer] img')
        .evaluate((img) => img.naturalWidth),
    )
    .toBe(1200)
  await shot(page, 'image')
})

test('phone-width viewer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(artifacts.report.url)
  await expect(
    page
      .frameLocator('iframe')
      .getByRole('heading', { name: 'Small changes. More time outside.' }),
  ).toBeVisible()
  await expect(page.locator('.rd-i')).toBeVisible()
  await shot(page, 'phone')
})

test('CLI transcript from a real share command', async ({ page }) => {
  expect(demo.transcript).toMatch(/url:\s+http:\/\//)
  expect(demo.transcript).not.toContain('rdp_')
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.setContent(transcriptPage(demo.transcript))
  await expect(page.locator('pre')).toContainText(/url:\s+http:\/\//)
  await shot(page, 'cli', { bottom: page.locator('footer') })
})

test('dashboard at phone width: sidebar sheet and no overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  for (const route of ['/artifacts', `/artifacts/${artifacts.report.id}`]) {
    await page.goto(demo.app + route)
    await expect(page.getByRole('heading').first()).toBeVisible()
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
  }
  await page.getByRole('combobox', { name: 'Section' }).click()
  await page.getByRole('option', { name: 'Access log' }).click()
  await expect(
    page.getByRole('columnheader', { name: 'Outcome' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Toggle Sidebar' }).first().click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByRole('link', { name: 'API tokens' })).toBeVisible()
  await sheet.getByRole('link', { name: 'API tokens' }).click()
  await expect(sheet).toBeHidden()
  await expect(
    page.getByText('Garden notebook agent', { exact: true }),
  ).toBeVisible()
})

test('admin overview', async ({ page, context }) => {
  await session(context, 'demo-admin')
  await page.setViewportSize({ width: 1280, height: 420 })
  await page.goto(demo.app + '/admin')
  await expect(page.getByText('Users', { exact: true }).last()).toBeVisible()
  await expect(page.getByText('Blob storage', { exact: true })).toBeVisible()
  // The whole 420px viewport: cropping below the cards would cut through the
  // sidebar's account footer.
  await shot(page, 'admin')
})

test('admin abuse reports queue', async ({ page, context }) => {
  await session(context, 'demo-admin')
  await page.goto(demo.app + '/admin/reports')
  await expect(page.getByText('Visitor report', { exact: true })).toBeVisible()
  await expect(
    page.getByText('Fictional moderation exercise:', { exact: false }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Revoke artifact', exact: true }),
  ).toBeVisible()
  await shot(page, 'admin-reports', {
    bottom: page.locator('[data-slot="card"]').last(),
  })
})

test('site navigation, PDF preview and seeded token names', async ({
  page,
}) => {
  await page.goto(artifacts.site.url)
  await page
    .frameLocator('iframe')
    .getByRole('link', { name: 'Plan your first visit' })
    .click()
  await expect(
    page
      .frameLocator('iframe')
      .getByRole('heading', { name: 'Start with a Saturday.' }),
  ).toBeVisible()
  await page.goto(artifacts.pdf.url)
  await expect(
    page.getByRole('heading', { name: 'spring-review.pdf' }),
  ).toBeVisible()
  await expect(page.locator('.preview iframe')).toHaveAttribute(
    'title',
    'spring-review.pdf',
  )
  await page.goto(demo.app + '/tokens')
  await expect(
    page.getByText('Garden notebook agent', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('Weekly report job', { exact: true }),
  ).toBeVisible()
})

test('limited visits have a gate and expired links reveal no content', async ({
  page,
}) => {
  await page.goto(artifacts.limited.url)
  await expect(
    page.getByRole('button', { name: 'Open', exact: true }),
  ).toBeVisible()
  await expect(page.locator('[data-file-viewer]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.locator('[data-file-viewer] img')).toBeVisible()
  const response = await page.goto(artifacts.expired.url)
  expect(response.status()).toBe(404)
  await expect(page.getByText('Not found', { exact: true })).toBeVisible()
  await expect(page.locator('iframe')).toHaveCount(0)
})

const siteFolder = fileURLToPath(
  new URL('../../scripts/demo/content/site', import.meta.url),
)

// The folder input is the keyboard and touch path to the same code the drop
// uses. A real folder drop needs a native drag the test browser does not offer.
async function pickSite(page) {
  await page.goto(demo.app + '/artifacts')
  await page
    .locator('input[type=file][webkitdirectory]')
    .setInputFiles(siteFolder)
  const card = page.locator('[data-slot="card"]', { hasText: 'New artifact' })
  await expect(card.getByText('site', { exact: true })).toBeVisible()
  await expect(
    card.getByText('3 files, a site starting at index.html'),
  ).toBeVisible()
  return card
}

test('publishing a folder shows what it becomes before anything is sent', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1100 })
  const card = await pickSite(page)
  await expect(card.getByLabel('Title')).toBeVisible()
  await expect(card.getByLabel('Expiry')).toBeVisible()
  await expect(card.getByLabel('Password (optional)')).toBeVisible()
  await expect(card.getByLabel('Note')).toBeVisible()
  await expect(card.getByRole('button', { name: 'Publish' })).toBeEnabled()
  await expect(
    card.getByRole('button', { name: 'Choose something else' }),
  ).toBeVisible()
  await shot(page, 'upload-form', { region: card })
})

test('upload progress while the server holds the first chunk', async ({
  page,
}) => {
  // The request is delayed, not answered: the server and its reply are real.
  let release
  const gate = new Promise((resolve) => (release = resolve))
  await page.route(/\/uploads\/[^/?]+/, async (route) => {
    if (
      route.request().method() === 'PUT' ||
      route.request().method() === 'PATCH'
    )
      await gate
    await route.continue()
  })
  await page.setViewportSize({ width: 1280, height: 1100 })
  const card = await pickSite(page)
  await card.getByLabel('Title').fill('Fieldnotes open garden')
  await card.getByRole('button', { name: 'Publish' }).click()
  await expect(card.getByText('Uploading', { exact: true })).toBeVisible()
  await expect(card.getByRole('progressbar')).toBeVisible()
  await expect(card.getByRole('button', { name: 'Cancel' })).toBeEnabled()
  await shot(page, 'upload-progress', { region: card })
  release()
  await expect(
    page.getByRole('heading', { name: 'Fieldnotes open garden' }),
  ).toBeVisible()
})

test('artifact page has a new-version drop zone, off for encrypted links', async ({
  page,
}) => {
  await page.goto(`${demo.app}/artifacts/${artifacts.report.id}`)
  await expect(
    page.getByRole('heading', { name: 'Spring garden review' }),
  ).toBeVisible()
  const zone = page.getByRole('group', {
    name: 'Drop files or a folder to publish a new version',
  })
  await expect(zone).toBeVisible()
  await expect(zone.getByText('The link stays the same')).toBeVisible()
  await expect(zone.getByRole('button', { name: 'Choose files' })).toBeEnabled()
  await shot(page, 'upload-version', {
    region: page.locator('[data-slot="card"]', { hasText: 'New version' }),
  })
  await page.goto(`${demo.app}/artifacts/${artifacts.e2e.id}`)
  const locked = page.getByRole('group', {
    name: 'New versions of encrypted artifacts come from the CLI',
  })
  await expect(locked).toBeVisible()
  await expect(locked).toContainText('redrop update')
  await expect(
    locked.getByRole('button', { name: 'Choose files' }),
  ).toBeDisabled()
})
