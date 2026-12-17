import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { env } from '../helpers/env'
import { adminStoragePath, writeState, type AdminState } from '../helpers/state'

// The first run of a fresh server: the one-time setup link from the server's
// log creates the admin through the browser. Every other spec signs in as this
// admin. The state survives in /state, which also lets a developer rerun a
// subset against a stack that is already set up.
test('the one-time setup link creates the admin account', async ({ page }) => {
  test.skip(existsSync(adminStoragePath), 'the admin already exists on this stack')
  expect(env.setupToken, 'SETUP_TOKEN from the server log').not.toBe('')

  const admin: AdminState = { username: 'admin', password: randomBytes(18).toString('base64url') }
  await page.goto(`/setup/${env.setupToken}`)
  await expect(page.getByText('Create the admin account')).toBeVisible()
  await page.getByLabel('Username').fill(admin.username)
  await page.getByLabel('Password', { exact: true }).fill(admin.password)
  await page.getByLabel('Confirm password').fill(admin.password)
  await page.getByRole('button', { name: 'Create admin account' }).click()
  await page.waitForURL('**/tokens?welcome=1')

  // Setup is over for good: the server no longer offers it.
  const config = await page.request.get('/api/v1/auth/config')
  expect(((await config.json()) as { setup_required: boolean }).setup_required).toBe(false)
  writeState('admin', admin)
  await page.context().storageState({ path: adminStoragePath })
})
