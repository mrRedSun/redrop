import { randomBytes } from 'node:crypto'
import { chmodSync, writeFileSync } from 'node:fs'
import { createUser, type ApiArtifact } from '../helpers/api'
import { Cli } from '../helpers/cli'
import { env, isArtifactUrl } from '../helpers/env'
import { expect, test, writeFile } from '../helpers/fixtures'
import { trackSecret } from '../helpers/secrets'
import { writeState, type UpgradeState } from '../helpers/state'
import { startTunnelApp } from '../helpers/tunnel-app'

// The upgrade profile's first phase, on the previous release (system-e2e/run.sh
// --profile upgrade): everything a deployment accumulates, published with
// that release's own CLI, for upgrade-verify.spec.ts to check on the
// candidate after run.sh swaps the image on the same data volume.
test.describe.configure({ mode: 'serial' })

/** A browser navigation, and the viewer frame's request for the page itself. */
const nav = { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' }
const frame = { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' }

const previousCli = process.env.REDROP_PREVIOUS_CLI
const marker = (name: string) => `UPGRADE-${name}-${randomBytes(6).toString('hex')}`

test('the previous release holds every kind of state an upgrade must carry', async ({ browser, adminApi, dir }) => {
  expect(previousCli, 'REDROP_PREVIOUS_CLI (the previous release CLI)').toBeTruthy()
  const fromVersion = JSON.stringify(await adminApi.get<unknown>('/api/v1/version'))

  // A second account, and an API token the previous release's CLI logs in with.
  const user = { username: `upgrade-${randomBytes(3).toString('hex')}`, password: trackSecret('password (upgrade user)', randomBytes(18).toString('base64url')) }
  await (await createUser(adminApi, user.username, user.password)).api.dispose()
  const tokenName = `upgrade-${randomBytes(3).toString('hex')}`
  const token = await adminApi.createToken(tokenName)
  trackSecret('API token (upgrade)', token.secret)
  const cli = new Cli(dir, previousCli)
  await cli.login(env.appUrl, token.secret)
  expect((await cli.json<{ me: { token_name: string } }>(['whoami'])).me.token_name).toBe(tokenName)

  // A plain page with two versions.
  const first = marker('PLAIN-V1')
  const second = marker('PLAIN-V2')
  const page = writeFile(dir, 'page.html', `<!doctype html><title>Upgrade page</title><h1>${first}</h1>`)
  const plain = await cli.json<ApiArtifact>(['share', page, '--old-versions'])
  writeFile(dir, 'page.html', `<!doctype html><title>Upgrade page</title><h1>${second}</h1>`)
  await cli.ok(['update', plain.id, page])
  expect((await adminApi.artifact(plain.id)).versions).toBe(2)
  const body = await fetch(plain.url, { headers: frame })
  expect(body.status).toBe(200)
  expect(await body.text()).toContain(second)

  // A password-gated page.
  const gatedMarker = marker('GATED')
  const password = trackSecret('link password (upgrade)', `gate-${randomBytes(12).toString('base64url')}`)
  const pwFile = writeFile(dir, 'pw.txt', `${password}\n`)
  chmodSync(pwFile, 0o600)
  const gated = await cli.json<ApiArtifact>(['share', writeFile(dir, 'gated.html', `<!doctype html><title>Gated</title><h1>${gatedMarker}</h1>`), '--password-file', pwFile])
  expect(gated.has_password).toBe(true)

  // An end-to-end encrypted file, opened once in the browser to prove it decrypts before the upgrade.
  const plaintext = trackSecret('e2e plaintext (upgrade)', marker('E2E'))
  const encrypted = await cli.json<ApiArtifact>(['share', writeFile(dir, 'secret.txt', `${plaintext}\n`), '--e2e'])
  expect(encrypted.e2e).toBe(true)
  const key = new URL(encrypted.url).hash.replace(/^#k=/, '')
  expect(key.length).toBeGreaterThanOrEqual(40)
  trackSecret('e2e link key (upgrade)', key)
  {
    const context = await browser.newContext()
    const viewer = await context.newPage()
    await viewer.goto(encrypted.url)
    await viewer.locator('#rd-intake-open').click()
    await viewer.waitForURL((u) => isArtifactUrl(u))
    await expect(viewer.frameLocator('#rd-frame').locator('body')).toContainText(plaintext, { timeout: 30_000 })
    await context.close()
  }

  // A review guide.
  const demo = '/src/web/packages/review/demo/public'
  const review = await cli.json<{ id: string; url: string }>(['review', 'publish', '--guide', `${demo}/guide.json`, '--diff', `${demo}/change.diff`, '--ttl', '7d'])

  // A tunnel: registered and serving while its command runs, offline once it stops.
  const app = await startTunnelApp()
  const running = cli.start(['tunnel', String(app.port), '--no-info', '--json'])
  let tunnel: { id: string; url: string }
  try {
    const url = (await running.waitForOutput(/"url":"([^"]+)"/))[1]!
    await running.waitForOutput(/"event":"online"/)
    const through = await fetch(`${url}headers`)
    expect(through.status).toBe(200)
    const listed = (await cli.json<ApiArtifact[]>(['list'])).find((a) => a.url === url)
    expect(listed?.kind).toBe('tunnel')
    tunnel = { id: listed!.id, url }
  } finally {
    const stopped = await running.stop('SIGINT')
    expect(stopped.code === 0 || stopped.code === null || stopped.code === 130, stopped.stderr).toBe(true)
    await app.close()
  }
  await expect.poll(async () => (await fetch(tunnel.url, { headers: nav })).status).toBe(503)
  expect(await (await fetch(tunnel.url, { headers: nav })).text()).toContain('This tunnel is offline')

  // An artifact the admin revoked: gone for visitors.
  const revoked = await cli.json<ApiArtifact>(['share', writeFile(dir, 'revoked.html', '<!doctype html><h1>revoked before the upgrade</h1>')])
  await adminApi.patch(`/api/v1/admin/artifacts/${revoked.id}`, { revoked: true })
  expect((await fetch(revoked.url, { headers: nav })).status).toBe(404)

  const state: UpgradeState = {
    fromVersion,
    user,
    token: { id: token.id, name: tokenName, secret: token.secret },
    plain: { id: plain.id, url: plain.url, marker: second, firstMarker: first },
    passwordGated: { id: gated.id, url: gated.url, marker: gatedMarker, password },
    encrypted: { id: encrypted.id, url: encrypted.url, marker: plaintext },
    review,
    tunnel,
    revoked: { id: revoked.id, url: revoked.url },
  }
  writeState('upgrade', state)

  // The summary next to the failure artifacts: ids and links, never a key, password or token.
  const manifest = {
    from: fromVersion,
    artifacts: {
      plain: { id: plain.id, url: plain.url, versions: 2 },
      passwordGated: { id: gated.id, url: gated.url },
      encrypted: { id: encrypted.id, url: encrypted.url.split('#')[0] },
      review: { id: review.id },
      tunnel: { id: tunnel.id, url: tunnel.url, online: false },
      revoked: { id: revoked.id, url: revoked.url, status: 'revoked' },
    },
    user: user.username,
    token: tokenName,
  }
  const manifestPath = process.env.E2E_UPGRADE_MANIFEST
  if (manifestPath) writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o666 })
})
