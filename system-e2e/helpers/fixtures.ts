import { mkdtempSync, writeFileSync } from 'node:fs'
import { test as base, expect, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { Api } from './api'
import { Cli } from './cli'
import { appOrigin, env, scratchRoot } from './env'
import { adminStoragePath, readState, type AdminState } from './state'

export { expect }

interface Fixtures {
  /** A fresh, empty directory for files this test creates. */
  dir: string
  /** The admin's API session (cookies from the setup spec). */
  adminApi: Api
  /** A CLI with its own HOME and config, logged in as the admin with a new token. */
  cli: Cli
}

interface WorkerFixtures {
  admin: AdminState
}

/** Spec base: the admin account, an API session, and an isolated CLI per test. */
export const test = base.extend<Fixtures, WorkerFixtures>({
  admin: [async ({}, use) => use(readState<AdminState>('admin')), { scope: 'worker' }],

  dir: async ({}, use) => {
    await use(mkdtempSync(`${scratchRoot}/t-`))
  },

  adminApi: async ({}, use) => {
    const api = await Api.open(adminStoragePath)
    await use(api)
    await api.dispose()
  },

  cli: async ({ dir, adminApi }, use) => {
    const cli = new Cli(dir)
    const { secret } = await adminApi.createToken(`cli-${Date.now().toString(36)}`)
    await cli.login(env.appUrl, secret)
    await use(cli)
  },
})

/** A browser context that is signed in as the admin. */
export async function adminContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ storageState: adminStoragePath })
}

/** Signs in through the login form and waits for the dashboard. */
export async function signIn(page: Page, username: string, password: string): Promise<void> {
  await page.goto('/login')
  await page.getByLabel('Username').fill(username)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL((u) => u.origin === appOrigin && !u.pathname.startsWith('/login'))
}

/** Writes a file under dir (creating nothing else) and returns its path. */
export function writeFile(dir: string, name: string, body: string | Buffer): string {
  const path = `${dir}/${name}`
  writeFileSync(path, body)
  return path
}

/** The four-word slug of an artifact link, https://<slug>.<content host>/ . */
export function slugOf(url: string): string {
  const host = new URL(url).hostname
  expect(host.endsWith(`.${env.contentHost}`), `${url} is an artifact link`).toBe(true)
  return host.slice(0, -(env.contentHost.length + 1))
}
