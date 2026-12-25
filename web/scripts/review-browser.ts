// Smoke-test the built review demo in a fresh browser context. No server or live artifact.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'

const root = join(import.meta.dirname, '../dist/review-demo')
const origin = 'https://review.test'
const files = new Set(readdirSync(root, { recursive: true, encoding: 'utf8' }))
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, chromiumSandbox: true })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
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
  await page.getByText('Suggested: Require an automated test').waitFor()
  await click('Start review')
  // Opening a stop is navigation, which is never sent: nothing saves yet.
  assert.equal(await page.getByText('Saved', { exact: true }).count(), 0)
  await fits()
  assert.equal(await dirty(), false)
  await page.getByRole('heading', { name: 'What you need to know' }).waitFor()
  await page.getByRole('heading', { name: 'Context' }).waitFor()
  const test = page.getByRole('radio', { name: /Require an automated test/ })
  const checklist = page.getByRole('radio', { name: /Use a review checklist/ })
  await page.getByText('Use a review checklist').tap()
  assert.ok(await checklist.isChecked())
  await click('Clear answer')
  assert.equal(await checklist.isChecked(), false)
  await checklist.check()
  await click('Add a note')
  const note = page.getByPlaceholder('Add a note…')
  await note.fill('Require a test.')
  assert.equal(await dirty(), true)
  await click('Next stop')
  await page.goBack()
  assert.equal(await note.inputValue(), 'Require a test.')
  await checklist.press('ArrowLeft')
  assert.ok(await test.isChecked())
  const finish = () =>
    page
      .getByRole('banner')
      .getByRole('button', { name: /Finish/ })
      .click()
  const dialog = page.getByRole('dialog')
  await finish()
  await dialog.getByRole('button', { name: 'Send', exact: true }).click()
  await dialog.getByText('Require an automated test', { exact: true }).waitFor()
  await click('Keep reviewing')
  await page.getByText('Require a test.', { exact: true }).waitFor()
  await page.getByText('Saved', { exact: true }).waitFor({ state: 'attached' })
  await click('Agent view (demo)')
  const log = await page.getByLabel('Saved events').innerText()
  const answers = log
    .split('\n')
    // Each line is a committed event with its sequence number, as `redrop review wait` reads them.
    .map((line) => JSON.parse(line).event)
    .filter((event) => event.type === 'answer.set')
  assert.deepEqual(
    answers.map((event) => [event.optionId, event.body]),
    [
      ['review', ''],
      [null, ''],
      ['review', ''],
      ['test', ''],
      ['test', 'Require a test.'],
    ],
  )
  // At 1080px and wider, Agent view takes the reading column's first row; the stop stays in that column.
  await page.setViewportSize({ width: 1440, height: 900 })
  const left = (selector: string) => page.locator(selector).evaluate((el) => el.getBoundingClientRect().left)
  const railRight = await page.locator('.rail').evaluate((el) => el.getBoundingClientRect().right)
  assert.equal(await left('#review-main'), await left('#agent-view'))
  assert.ok((await left('#review-main')) > railRight)
  await page.setViewportSize({ width: 390, height: 844 })
  await click('Close agent view')
  await click('Remove note')
  assert.ok(await test.isChecked())
  await click('Add a note')
  await note.fill('Check renames.')
  await click('Save note')
  await page.getByText('Saved', { exact: true }).waitFor({ state: 'attached' })
  await page.reload()
  await page.getByText('Check renames.', { exact: true }).waitFor()
  assert.ok(await test.isChecked())
  await click('Needs changes')
  const table = page.getByRole('table').first()
  const added = table.locator('.diff-row-add').first()
  assert.equal(await added.locator('.diff-code > span').first().innerText(), '+')
  assert.ok(
    await added
      .getByRole('button', { name: /Comment on/ })
      .locator('svg.lucide-message-square')
      .isVisible(),
  )
  const active = table.locator('[data-gutter][tabindex="0"]')
  await active.focus()
  await page.keyboard.press('Shift+ArrowDown')
  assert.equal(await table.locator('[aria-pressed=true]').count(), 2)
  await page.keyboard.press('Enter')
  await table.getByRole('textbox').fill('Check this range.')
  await page.keyboard.press('Escape')
  assert.ok(await active.evaluate((el) => el === document.activeElement))
  await fits()
  await finish()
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
  // The finish waits for the server: a failed send says so, and the review is not shown finished.
  await page.getByRole('banner').getByText('Couldn’t save.').waitFor()
  assert.equal(await page.getByText('Review complete').count(), 0)
  await page.evaluate(() => document.documentElement.removeAttribute('data-fail-append'))
  await click('Retry')
  await page.getByText('Review complete').waitFor()
  await fits()
  await page.getByText('Your choice: Require an automated test').waitFor()
  await page.reload()
  await page.getByText('Your choice: Require an automated test').waitFor()

  // A separate guide revision with no options still accepts an ordinary text answer.
  const guide = JSON.parse(readFileSync(join(root, 'guide.json'), 'utf8'))
  guide.generatedAt = '2026-01-01T00:00:00Z'
  Object.assign(guide.stops[0].questions[0], { options: [], recommended: null })
  await page.route('**/guide.json', (route) => route.fulfill({ json: guide }))
  await page.reload()
  await click('Start review')
  const answer = page.getByPlaceholder('Your answer…')
  await answer.fill('Require a test.')
  await click('Save answer')
  await page.getByText('Require a test.', { exact: true }).waitFor()
  await click('Clear answer')
  assert.equal(await answer.inputValue(), '')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
