import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Api, type ApiArtifact } from '../helpers/api'
import { env, isArtifactUrl } from '../helpers/env'
import { adminContext, expect, test, writeFile } from '../helpers/fixtures'
import { expectNoLeaks } from '../helpers/hygiene'
import { trackSecret } from '../helpers/secrets'
import { adminStoragePath, readState, type UpgradeState } from '../helpers/state'
import { startTunnelApp } from '../helpers/tunnel-app'
import type { Browser } from '@playwright/test'

// The upgrade profile's second phase: system-e2e/run.sh stopped the previous
// release and started the candidate on the same data volume. Everything
// upgrade-seed.spec.ts created still works, a revocation stays in force, and
// new publishes work on the migrated database.
test.describe.configure({ mode: 'serial' })

const nav = { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' }
const frame = { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' }

const state = () => readState<UpgradeState>('upgrade')

/** Opens an end-to-end link in a fresh context and waits for the decrypted text. */
async function decrypts(browser: Browser, link: string, text: string): Promise<void> {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(link)
  await page.locator('#rd-intake-open').click()
  await page.waitForURL((u) => isArtifactUrl(u))
  await expect(page.frameLocator('#rd-frame').locator('body')).toContainText(text, { timeout: 30_000 })
  await context.close()
}

test('the candidate took over the data volume without a new setup link', async ({ adminApi }) => {
  const log = readFileSync(env.serverLog, 'utf8').split('\n')
  expect(log.filter((l) => l.includes('msg="redrop listening"')), 'one start per release').toHaveLength(2)
  expect(log.filter((l) => l.includes('no users exist yet'))).toHaveLength(1)
  const now = JSON.stringify(await adminApi.get<unknown>('/api/v1/version'))
  test.info().annotations.push({ type: 'upgrade', description: `${state().fromVersion} -> ${now}` })
})

test('the dashboard session, the API token and the other account survive', async ({ browser, admin, cli }) => {
  const s = state()
  const api = await Api.open(adminStoragePath)
  expect((await api.me()).user.username).toBe(admin.username)
  await api.dispose()
  const context = await adminContext(browser)
  const page = await context.newPage()
  await page.goto('/artifacts')
  await expect(page).toHaveURL(/\/artifacts$/)
  await expect(page.getByRole('heading', { name: 'Artifacts' }).first()).toBeVisible()
  await context.close()

  const res = await fetch(`${env.appUrl}/api/v1/me`, { headers: { Authorization: `Bearer ${s.token.secret}`, Accept: 'application/json' } })
  expect(res.status).toBe(200)
  expect(((await res.json()) as { token_name: string }).token_name).toBe(s.token.name)
  const whoami = await cli.json<{ me: { token_name: string } }>(['whoami'], { env: { REDROP_TOKEN: s.token.secret } })
  expect(whoami.me.token_name).toBe(s.token.name)

  const user = await Api.login(s.user.username, s.user.password)
  expect((await user.me()).user.username).toBe(s.user.username)
  await user.dispose()
})

test('the plain page renders, with its version history', async ({ browser, adminApi }) => {
  const { plain } = state()
  const info = await adminApi.artifact(plain.id)
  expect(info).toMatchObject({ status: 'active', version: 2, versions: 2 })
  const versions = await adminApi.list<{ number: number }>(`/api/v1/artifacts/${plain.id}/versions`)
  expect(versions.map((v) => v.number).sort()).toEqual([1, 2])
  const body = await fetch(plain.url, { headers: frame })
  expect(await body.text()).toContain(plain.marker)
  // The first version's bytes survived too: roll back to it, then forward again.
  await adminApi.post(`/api/v1/artifacts/${plain.id}/versions/1/activate`)
  expect(await (await fetch(plain.url, { headers: frame })).text()).toContain(plain.firstMarker)
  await adminApi.post(`/api/v1/artifacts/${plain.id}/versions/2/activate`)
  expect(await (await fetch(plain.url, { headers: frame })).text()).toContain(plain.marker)

  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(plain.url)
  await expect(page.frameLocator('iframe').getByRole('heading', { name: plain.marker })).toBeVisible()
  await context.close()
})

test('the password gate still unlocks with the old password', async ({ browser }) => {
  const { passwordGated } = state()
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(passwordGated.url)
  await expect(page.getByRole('heading', { name: 'This link is password protected' })).toBeVisible()
  await page.getByLabel('Password').fill(passwordGated.password)
  await page.getByRole('button', { name: 'Open' }).click()
  await expect(page.frameLocator('iframe').getByRole('heading', { name: passwordGated.marker })).toBeVisible()
  await context.close()
})

test('the end-to-end encrypted file decrypts in the browser with its saved link', async ({ browser, adminApi }) => {
  const { encrypted } = state()
  expect((await adminApi.artifact(encrypted.id)).e2e).toBe(true)
  await decrypts(browser, encrypted.url, encrypted.marker)
})

test('the review guide still opens', async ({ browser }) => {
  const { review } = state()
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(review.url)
  await expect(page.getByRole('button', { name: 'Start review' })).toBeVisible()
  await context.close()
})

test('the stopped tunnel is still registered and offline', async ({ adminApi }) => {
  const { tunnel } = state()
  const info = await adminApi.get<ApiArtifact & { online?: boolean }>(`/api/v1/artifacts/${tunnel.id}`)
  expect(info).toMatchObject({ kind: 'tunnel', status: 'active' })
  expect(info.online).toBeFalsy()
  const res = await fetch(tunnel.url, { headers: nav })
  expect(res.status).toBe(503)
  expect(await res.text()).toContain('This tunnel is offline')
})

test('the admin revocation stays in force', async ({ adminApi }) => {
  const { revoked } = state()
  expect((await fetch(revoked.url, { headers: nav })).status).toBe(404)
  const info = await adminApi.get<ApiArtifact & { revoked_by_admin: boolean }>(`/api/v1/artifacts/${revoked.id}`)
  expect(info).toMatchObject({ status: 'revoked', revoked_by_admin: true })
})

test('new publishes work on the upgraded database: a page, an encrypted file and a tunnel', async ({ browser, cli, dir }) => {
  const pageMarker = `UPGRADED-PLAIN-${randomBytes(6).toString('hex')}`
  const page = await cli.json<ApiArtifact>(['share', writeFile(dir, 'new.html', `<!doctype html><title>New</title><h1>${pageMarker}</h1>`)])
  expect(await (await fetch(page.url, { headers: frame })).text()).toContain(pageMarker)

  const plaintext = trackSecret('e2e plaintext (after upgrade)', `UPGRADED-E2E-${randomBytes(8).toString('hex')}`)
  const encrypted = await cli.json<ApiArtifact>(['share', writeFile(dir, 'new.txt', `${plaintext}\n`), '--e2e'])
  trackSecret('e2e link key (after upgrade)', new URL(encrypted.url).hash.replace(/^#k=/, ''))
  await decrypts(browser, encrypted.url, plaintext)

  // The seeded tunnel's link comes back online with --id, and a new one
  // registers. Migration 13 left the seeded tunnel its synthetic version;
  // the new one has none. Both serve, revoke and delete the same way.
  const app = await startTunnelApp()
  const { tunnel } = state()
  const tunnels: { id: string; url: string }[] = []
  for (const args of [['--id', tunnel.id], []]) {
    const running = cli.start(['tunnel', String(app.port), '--no-info', '--json', ...args])
    try {
      const [, id, url] = (await running.waitForOutput(/"id":"([^"]+)","url":"([^"]+)"/))
      await running.waitForOutput(/"event":"online"/)
      if (args.length) expect([id, url]).toEqual([tunnel.id, tunnel.url])
      expect((await fetch(`${url}headers`)).status).toBe(200)
      tunnels.push({ id: id!, url: url! })
    } finally {
      const stopped = await running.stop('SIGINT')
      expect(stopped.code === 0 || stopped.code === null || stopped.code === 130, stopped.stderr).toBe(true)
    }
  }
  expect(tunnels).toHaveLength(2)
  for (const t of tunnels) {
    const info = await cli.json<ApiArtifact>(['info', t.id])
    expect(info).toMatchObject({ kind: 'tunnel', version: 1 })
    await cli.ok(['revoke', t.id])
    expect((await fetch(t.url, { headers: nav })).status).toBe(404)
    const refused = await cli.run(['tunnel', String(app.port), '--id', t.id])
    expect(refused.code, refused.stdout).not.toBe(0)
    expect(refused.stderr).toContain('revoked')
    await cli.ok(['delete', t.id, '--yes'])
    expect((await cli.run(['info', t.id])).code).not.toBe(0)
  }
  await app.close()
})

test('the log and the data directory hold no secret from either release', () => {
  expectNoLeaks()
})
