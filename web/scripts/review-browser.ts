// Smoke-test the built review demo in a fresh browser context. No server or live artifact.
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const root = join(import.meta.dirname, '../dist/review-demo')
const origin = 'https://review.test'
const files = new Set(readdirSync(root, { recursive: true, encoding: 'utf8' }))
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, chromiumSandbox: true })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.setDefaultTimeout(5000)
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    const file = url.pathname.slice(1) || 'index.html'
    if (url.origin !== origin || !files.has(file)) return route.abort()
    return route.fulfill({
      path: join(root, file),
      headers: {
        'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
      },
    })
  })
  // Drive the demo's simulated failures deterministically, without altering its transport.
  await page.addInitScript(() => {
    Math.random = () => (document.documentElement?.hasAttribute('data-fail-append') ? 0 : 0.25)
  })
  await page.goto(origin)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).first().click()
  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const dirty = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  await page.getByRole('heading', { level: 1 }).waitFor()
  await fits()
  await click('Start review')
  await page.getByText('Saved', { exact: true }).waitFor({ state: 'attached' })
  await fits()
  assert.equal(await dirty(), false)
  const answer = page.getByPlaceholder('Your answer…')
  await answer.fill('Require a test.')
  assert.equal(await dirty(), true)
  await click('Next stop')
  await page.goBack()
  assert.equal(await answer.inputValue(), 'Require a test.')
  await click('Save answer')
  await click('Needs changes')
  const table = page.getByRole('table').first()
  const active = table.locator('[data-gutter][tabindex="0"]')
  await active.focus()
  await page.keyboard.press('Shift+ArrowDown')
  assert.equal(await table.locator('[aria-pressed=true]').count(), 2)
  await page.keyboard.press('Enter')
  await table.getByRole('textbox').fill('Check this range.')
  await page.keyboard.press('Escape')
  assert.ok(await active.evaluate((el) => el === document.activeElement))
  await fits()
  const finish = () =>
    page
      .getByRole('banner')
      .getByRole('button', { name: /Finish/ })
      .click()
  await finish()
  const dialog = page.getByRole('dialog')
  assert.equal(await dialog.locator(':checked').count(), 0)
  await dialog.getByLabel('Approve').check()
  await dialog.getByRole('alert').waitFor()
  const submit = dialog.getByRole('button', { name: /Submit|Waiting/ })
  assert.ok(await submit.isDisabled())
  await click('Discard')
  await dialog.locator('summary').click()
  await dialog
    .getByText(/No verdict/)
    .first()
    .click()
  await page.locator('[id^=verdict-]:focus').waitFor()
  await finish()
  await dialog.getByLabel('Request changes').check()
  await dialog.getByRole('button', { name: 'Submit review', disabled: false }).waitFor()
  await page.evaluate(() => document.documentElement.setAttribute('data-fail-append', ''))
  await click('Submit review')
  await page.getByText('Review not saved').waitFor()
  await page.evaluate(() => document.documentElement.removeAttribute('data-fail-append'))
  await click('Retry')
  await page.getByText('Review complete').waitFor()
  await fits()
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
