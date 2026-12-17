import { readFileSync } from 'node:fs'
import { Api, type ApiArtifact, type ApiUser } from '../helpers/api'
import { env } from '../helpers/env'
import { adminContext, expect, test } from '../helpers/fixtures'
import { expectNoLeaks } from '../helpers/hygiene'
import { adminStoragePath, readState, type E2eState, type PersistedState } from '../helpers/state'

// Runs after system-e2e/run.sh stopped the server container and started it
// again on the same data volume: everything the first phase created is still
// there, and nothing leaked into the log across both lifetimes of the server.
test.describe.configure({ mode: 'serial' })

/** A browser navigation, and the viewer frame's request for the page itself. */
const nav = { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' }
const frame = { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' }

test('the server restarted on the same data, with no new setup link', () => {
  const log = readFileSync(env.serverLog, 'utf8')
  const starts = log.split('\n').filter((l) => l.includes('msg="redrop listening"'))
  expect(starts, 'one start before the restart and one after').toHaveLength(2)
  expect(log.split('\n').filter((l) => l.includes('no users exist yet'))).toHaveLength(1)
})

test('sessions survive: the admin is still signed in, in the API and in a browser', async ({ browser, admin }) => {
  const api = await Api.open(adminStoragePath)
  expect((await api.me()).user.username).toBe(admin.username)
  await api.dispose()

  const context = await adminContext(browser)
  const page = await context.newPage()
  await page.goto('/artifacts')
  await expect(page).toHaveURL(/\/artifacts$/)
  await expect(page.getByRole('heading', { name: 'Artifacts' }).first()).toBeVisible()
  await context.close()
})

test('API tokens survive, and the CLI works with them', async ({ cli }) => {
  const state = readState<PersistedState>('persisted')
  const res = await fetch(`${env.appUrl}/api/v1/me`, { headers: { Authorization: `Bearer ${state.tokenSecret}`, Accept: 'application/json' } })
  expect(res.status).toBe(200)
  expect(((await res.json()) as { token_name: string }).token_name).toBe(state.tokenName)
  const whoami = await cli.json<{ me: { token_name: string } }>(['whoami'], { env: { REDROP_TOKEN: state.tokenSecret } })
  expect(whoami.me.token_name).toBe(state.tokenName)
})

test('artifacts survive, and an admin revocation and a disabled account stay in force', async ({ adminApi }) => {
  const state = readState<PersistedState>('persisted')

  expect((await fetch(state.artifactUrl, { headers: nav })).status).toBe(200)
  const body = await fetch(state.artifactUrl, { headers: frame })
  expect(body.status).toBe(200)
  expect(await body.text()).toContain(state.artifactBody)
  const info = await adminApi.artifact(state.artifactId)
  expect(info).toMatchObject({ title: state.artifactTitle, status: 'active', version: 1 })

  expect((await fetch(state.revokedArtifactUrl, { headers: nav })).status).toBe(404)
  const revoked = await adminApi.get<ApiArtifact & { revoked_by_admin: boolean }>(`/api/v1/artifacts/${state.revokedArtifactId}`)
  expect(revoked).toMatchObject({ status: 'revoked', revoked_by_admin: true })

  const users = await adminApi.list<ApiUser>('/api/v1/admin/users')
  expect(users.find((u) => u.username === state.disabledUser)?.disabled).toBe(true)
  const login = await Api.open()
  const attempt = await login.ctx.post('/api/v1/auth/login', { data: { username: state.disabledUser, password: state.disabledPassword } })
  expect(attempt.ok()).toBe(false)
  await login.dispose()
})

test('an end-to-end encrypted artifact still opens with its link and decrypts in the browser', async ({ browser, adminApi }) => {
  const state = readState<E2eState>('e2e')
  expect((await adminApi.artifact(state.artifactId)).version).toBe(state.version)

  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(state.link)
  const open = page.locator('#rd-intake-open')
  await open.waitFor({ state: 'visible' })
  await open.click()
  await page.waitForURL((u) => u.hostname.endsWith(`.${env.contentHost}`))
  await expect(page.frameLocator('#rd-frame').locator('body')).toContainText(state.plaintext, { timeout: 30_000 })
  await context.close()
})

test('the log and the data directory hold no secret, before or after the restart', () => {
  expectNoLeaks()
})
