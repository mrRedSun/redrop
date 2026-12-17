import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { Api, createUser, type ApiArtifact, type ApiToken } from '../helpers/api'
import { apexUrl, appOrigin, env } from '../helpers/env'
import { adminContext, expect, test, writeFile } from '../helpers/fixtures'
import { expectNoLeaks } from '../helpers/hygiene'
import { trackSecret } from '../helpers/secrets'
import { writeState, type PersistedState } from '../helpers/state'
import { startTunnelApp } from '../helpers/tunnel-app'

// What the reverse proxy changes: the server sees only Caddy, trusts exactly
// one forwarded hop, and the dashboard and artifact origins stay apart. Runs
// last in the first phase; its final test spends the sign-in rate limit.
test.describe.configure({ mode: 'serial' })

const suffix = randomBytes(3).toString('hex')

test('session cookies are __Host- Secure and HttpOnly, and never reach an artifact origin', async ({ browser, cli, dir, admin }) => {
  // The raw Set-Cookie of a password login.
  const login = await Api.open()
  const res = await login.ctx.post('/api/v1/auth/login', { data: { username: admin.username, password: admin.password } })
  expect(res.ok()).toBe(true)
  const setCookie = res.headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie').map((h) => h.value)
  const session = setCookie.find((c) => c.startsWith('__Host-redrop_session='))
  expect(session, setCookie.join('\n')).toBeDefined()
  expect(session).toMatch(/; Path=\//)
  expect(session).toMatch(/; HttpOnly/)
  expect(session).toMatch(/; Secure/)
  expect(session).toMatch(/; SameSite=Lax/)
  expect(session).not.toMatch(/Domain=/i)
  await login.dispose()

  // An artifact whose script tries to use the visitor's dashboard session.
  const probe = `<!doctype html><title>probe</title><pre id="out">pending</pre><script>
(async () => {
  const o = { cookie: document.cookie }
  try {
    const r = await fetch(${JSON.stringify(appOrigin)} + '/api/v1/me', { credentials: 'include', headers: { Accept: 'application/json' } })
    o.status = r.status
    o.body = (await r.text()).slice(0, 300)
  } catch (e) { o.error = String(e) }
  document.getElementById('out').textContent = JSON.stringify(o)
})()
</script>`
  const shared = await cli.json<ApiArtifact>(['share', writeFile(dir, 'probe.html', probe)])

  const context = await adminContext(browser)
  // Every cookie name a request to the content domain carries.
  const sent: string[] = []
  context.on('request', (r) => {
    const host = new URL(r.url()).hostname
    if (host === env.contentHost || host.endsWith(`.${env.contentHost}`)) {
      void r.headerValue('cookie').then((c) => c && sent.push(...c.split(/;\s*/).map((kv) => kv.split('=')[0]!)))
    }
  })
  const page = await context.newPage()
  // The dashboard session is in this context, as in a signed-in browser.
  expect(((await (await page.request.get(`${appOrigin}/api/v1/me`, { headers: { Accept: 'application/json' } })).json()) as { user: { username: string } }).user.username).toBe(admin.username)
  // The viewer page, whose frame runs the artifact's script...
  await page.goto(shared.url)
  const frame = page.frameLocator('iframe').locator('#out')
  await expect(frame).not.toHaveText('pending')
  // ...and a direct view, where the script runs at the artifact's own origin.
  await page.goto(`${shared.url}?redrop-info=0`)
  await expect(page.locator('#out')).not.toHaveText('pending')
  const out = JSON.parse((await page.locator('#out').textContent()) ?? '{}') as { cookie: string; status?: number; body?: string; error?: string }
  expect(out.cookie).not.toMatch(/redrop/)
  expect(out.body ?? '').not.toContain(admin.username)
  expect([undefined, 401, 403]).toContain(out.status)

  await page.goto(`${apexUrl}/`)
  // The artifact origin has a cookie of its own (a host-only view marker); the dashboard's never goes there.
  expect(sent.length, 'the artifact origin did set and receive its own cookie').toBeGreaterThan(0)
  expect(sent.filter((name) => !name.startsWith('__Host-rd_'))).toEqual([])
  const jar = await context.cookies()
  const dashboard = jar.filter((c) => c.name.startsWith('__Host-redrop_'))
  expect(dashboard.length).toBeGreaterThan(0)
  expect(dashboard.every((c) => c.domain === new URL(appOrigin).hostname && c.secure && c.httpOnly)).toBe(true)
  expect((await context.cookies(shared.url)).filter((c) => c.name.startsWith('__Host-redrop_'))).toEqual([])
  expect((await context.cookies(apexUrl)).filter((c) => c.name.startsWith('__Host-redrop_'))).toEqual([])
  expect((await context.cookies(appOrigin)).filter((c) => c.name.startsWith('__Host-rd_'))).toEqual([])
  await context.close()
})

test('a tunnel carries WebSocket and server-sent events through Caddy TLS, and a spoofed X-Forwarded-For is ignored', async ({ browser, cli }) => {
  const app = await startTunnelApp()
  const tunnel = cli.start(['tunnel', String(app.port), '--no-info', '--json'])
  try {
    const started = await tunnel.waitForOutput(/"url":"([^"]+)"/)
    await tunnel.waitForOutput(/"event":"online"/)
    const url = started[1]!

    // A browser that claims to be someone else: both the page's requests and its WebSocket carry the claim.
    const spoof = '203.0.113.9'
    const context = await browser.newContext({ extraHTTPHeaders: { 'X-Forwarded-For': spoof } })
    const page = await context.newPage()
    await page.goto(url)
    const out = page.locator('#out')
    await expect(out).toHaveAttribute('data-ws', 'echo:hello through caddy')
    await expect(out).toHaveAttribute('data-sse', '4')
    expect(await out.getAttribute('data-ws-error')).toBeNull()
    // Events arrived as they were sent (every 400 ms), not in one burst at the end.
    const times = ((await out.getAttribute('data-sse-times')) ?? '').split(',').map(Number)
    expect(times).toHaveLength(4)
    expect(times[3]! - times[0]!).toBeGreaterThan(900)
    await context.close()

    // The app behind the tunnel sees one resolved client address, Caddy's view of the visitor.
    const res = await fetch(`${url}headers`, { headers: { 'X-Forwarded-For': spoof, 'X-Real-IP': spoof, Forwarded: `for=${spoof}` } })
    expect(res.status).toBe(200)
    const seen = (await res.json()) as Record<string, string>
    expect(seen['x-forwarded-for']).toMatch(/^172\.30\.77\.\d+$/)
    expect(JSON.stringify(seen)).not.toContain(spoof)
    expect(seen['x-forwarded-proto']).toBe('https')
    expect(seen['x-forwarded-host']).toBe(new URL(url).host)
    expect(seen['x-real-ip']).toBeUndefined()
    expect(seen.forwarded).toBeUndefined()
  } finally {
    const stopped = await tunnel.stop('SIGINT')
    expect(stopped.code === 0 || stopped.code === null || stopped.code === 130, stopped.stderr).toBe(true)
    await app.close()
  }
})

test('live reload reaches an open viewer through Caddy without reloading the page', async ({ browser, cli, dir }) => {
  const file = writeFile(dir, 'live.html', '<!doctype html><title>Live</title><h1>first draft</h1>')
  const shared = await cli.json<ApiArtifact>(['share', file])
  const watch = cli.start(['watch', shared.id, file, '--json'])
  try {
    await watch.waitForOutput(/"event":"live_on"/)
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto(shared.url)
    await expect(page.frameLocator('iframe').getByRole('heading', { name: 'first draft' })).toBeVisible()
    await page.getByRole('button', { name: 'About this shared page' }).click()
    await expect(page.locator('#rd-live')).toBeVisible()
    await page.evaluate(() => ((window as unknown as { __kept: number }).__kept = 1))

    writeFileSync(file, '<!doctype html><title>Live</title><h1>second draft</h1>')
    await expect(page.frameLocator('iframe').getByRole('heading', { name: 'second draft' })).toBeVisible({ timeout: 30_000 })
    expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept)).toBe(1)
    await context.close()
  } finally {
    await watch.stop('SIGINT')
  }
})

test('OIDC: sign up, link, sign in and unlink through the identity provider over HTTPS', async ({ browser, adminApi }) => {
  const oidc = (path: string, init?: RequestInit) => fetch(`${env.oidcUrl}${path}`, init)
  const setSubject = (sub: string, name: string) =>
    oidc('/_test/subject', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sub, email: `${sub}@usercontent.test`, name, preferred_username: sub }) })

  // Discovery and keys are served over the throwaway CA's certificate.
  const discovery = (await (await oidc('/.well-known/openid-configuration')).json()) as { issuer: string; jwks_uri: string }
  expect(discovery.issuer).toBe(env.oidcUrl)
  expect(((await (await fetch(discovery.jwks_uri)).json()) as { keys: unknown[] }).keys).toHaveLength(1)

  // Link: a password user adds the identity from the account page.
  const username = `ssouser-${suffix}`
  const password = randomBytes(15).toString('base64url')
  const user = await createUser(adminApi, username, password)
  const subject = `linked-${suffix}`
  await setSubject(subject, 'Linked Tester')
  const context = await browser.newContext({ storageState: await user.api.ctx.storageState() })
  const page = await context.newPage()
  await page.goto('/account')
  await expect(page.getByText('No linked identities.')).toBeVisible()
  await page.getByRole('link', { name: /Link Mock SSO/ }).click()
  await page.waitForURL(`${appOrigin}/account?linked=1`)
  await expect(page.getByText(`${subject}@usercontent.test`)).toBeVisible()
  const linked = await user.api.list<{ provider: string }>('/api/v1/me/identities')
  expect(linked.map((i) => i.provider)).toEqual(['mock'])

  // Sign in: no password, the identity alone.
  await page.getByRole('button', { name: new RegExp(username) }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await page.waitForURL((u) => u.pathname === '/login')
  await page.getByRole('link', { name: /Continue with Mock SSO/ }).click()
  await page.waitForURL(`${appOrigin}/artifacts`)
  const me = await page.request.get('/api/v1/me', { headers: { Accept: 'application/json' } })
  expect(((await me.json()) as { user: { username: string }; auth_method: string })).toMatchObject({ user: { username }, auth_method: 'oidc' })

  // Unlink, and the identity opens nothing any more.
  await page.goto('/account')
  await page.getByRole('button', { name: 'Unlink' }).click()
  await expect(page.getByText('No linked identities.')).toBeVisible()
  await page.getByRole('button', { name: new RegExp(username) }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await page.waitForURL((u) => u.pathname === '/login')
  await page.getByRole('link', { name: /Continue with Mock SSO/ }).click()
  await page.waitForURL((u) => u.pathname === '/login')
  expect((await page.request.get('/api/v1/me', { headers: { Accept: 'application/json' } })).status()).toBe(401)
  await context.close()

  // Invite sign-up: the invite page offers the provider and the identity creates the account.
  const invite = await adminApi.post<{ url: string }>('/api/v1/admin/invites', { note: `sso signup ${suffix}`, role: 'user' })
  trackSecret('invite token (sso)', invite.url.split('/').pop()!)
  const newSub = `invitee-${suffix}`
  await setSubject(newSub, 'Invited Tester')
  const fresh = await browser.newContext()
  const signup = await fresh.newPage()
  await signup.goto(invite.url)
  await signup.getByRole('link', { name: /Sign up with Mock SSO/ }).click()
  await signup.waitForURL((u) => u.origin === appOrigin && !u.pathname.startsWith('/invite/'))
  const created = (await (await signup.request.get('/api/v1/me', { headers: { Accept: 'application/json' } })).json()) as { user: { username: string; role: string } }
  expect(created.user.role).toBe('user')
  expect(created.user.username).toContain(newSub)
  await fresh.close()

  // The provider handled every leg: authorization with PKCE, token, and the keys fetched by the server.
  const log = (await (await oidc('/_test/log')).json()) as Array<{ route: string; ok?: boolean }>
  expect(log.filter((e) => e.route === 'authorize' && e.ok).length).toBeGreaterThanOrEqual(3)
  expect(log.filter((e) => e.route === 'token' && e.ok).length).toBeGreaterThanOrEqual(3)
  expect(log.filter((e) => e.ok === false)).toEqual([])
  await user.api.dispose()
})

test('state is prepared for the restart check', async ({ cli, dir, adminApi }) => {
  // An artifact with known content, and a token.
  const body = `persisted body ${suffix}`
  const shared = await cli.json<ApiArtifact>(['share', writeFile(dir, 'persist.html', `<!doctype html><title>Persisted ${suffix}</title><h1>${body}</h1>`), '--title', `Persisted ${suffix}`])
  const token = await adminApi.createToken(`persisted-${suffix}`)
  trackSecret('API token (persisted)', token.secret)

  // Admin-revoked: an artifact the owner cannot restore.
  const revoked = await cli.json<ApiArtifact>(['share', writeFile(dir, 'revoked.html', '<!doctype html><h1>to be revoked</h1>')])
  await adminApi.patch(`/api/v1/admin/artifacts/${revoked.id}`, { revoked: true })
  expect((await adminApi.artifact(revoked.id)).status).toBe('revoked')

  // A disabled account.
  const disabledPassword = randomBytes(15).toString('base64url')
  const disabled = await createUser(adminApi, `disabled-${suffix}`, disabledPassword)
  const users = await adminApi.list<{ id: string; username: string }>('/api/v1/admin/users')
  const id = users.find((u) => u.username === disabled.username)!.id
  await adminApi.patch(`/api/v1/admin/users/${id}`, { disabled: true })
  expect((await disabled.api.ctx.get('/api/v1/me', { headers: { Accept: 'application/json' } })).status()).toBe(401)
  await disabled.api.dispose()

  const tokens = await adminApi.list<ApiToken>('/api/v1/tokens')
  expect(tokens.some((t) => t.id === token.id)).toBe(true)
  const state: PersistedState = {
    artifactId: shared.id,
    artifactUrl: shared.url,
    artifactTitle: `Persisted ${suffix}`,
    artifactBody: body,
    tokenId: token.id,
    tokenName: `persisted-${suffix}`,
    tokenSecret: token.secret,
    revokedArtifactId: revoked.id,
    revokedArtifactUrl: revoked.url,
    disabledUser: disabled.username,
    disabledPassword,
    ssoUser: `ssouser-${suffix}`,
    ssoPassword: '',
  }
  writeState('persisted', state)
})

test('the log and the data directory hold no secret so far', () => {
  expectNoLeaks()
})

// Last: it exhausts the per-network sign-in limit on purpose.
test('rotating X-Forwarded-For does not get around the per-network sign-in limit', async () => {
  const statuses: number[] = []
  for (let i = 0; i < 40; i++) {
    const res = await fetch(`${env.appUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-redrop-request': '1',
        // A new claimed address every time, as an attacker rotating sources would send.
        'x-forwarded-for': `198.51.100.${i + 1}`,
      },
      // A new name every time, so only the per-network limit can stop it.
      body: JSON.stringify({ username: `rotate-${suffix}-${i}`, password: 'not-a-password' }),
    })
    statuses.push(res.status)
  }
  expect(statuses, 'the server rate limits the one real network behind the spoofed addresses').toContain(429)
  expect(statuses.indexOf(429)).toBeLessThan(31)
  expect(statuses.slice(0, 3).every((s) => s === 401)).toBe(true)
})
