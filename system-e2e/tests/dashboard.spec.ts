import { randomBytes } from 'node:crypto'
import type { ApiArtifact, ApiReport, ApiUser } from '../helpers/api'
import { appOrigin, env } from '../helpers/env'
import { adminContext, expect, signIn, slugOf, test, writeFile } from '../helpers/fixtures'
import { mailpit } from '../helpers/mailpit'

// The management dashboard as people use it, in a real browser over HTTPS
// through Caddy: sign-in, tokens, invites that arrive by mail, artifact
// settings, and the abuse-report path from a visitor to the operator's inbox.
test.describe.configure({ mode: 'serial' })

const suffix = randomBytes(3).toString('hex')

test.describe('sign-in', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('password login persists across reloads and tabs, and logout ends only that session', async ({ page, context, admin, adminApi }) => {
    await signIn(page, admin.username, admin.password)
    await expect(page).toHaveURL(`${appOrigin}/artifacts`)

    const cookies = await context.cookies(appOrigin)
    const session = cookies.find((c) => c.name.startsWith('__Host-redrop_'))
    expect(session, 'a __Host- session cookie').toBeDefined()
    expect(session).toMatchObject({ secure: true, httpOnly: true, path: '/' })

    await page.reload()
    await expect(page).toHaveURL(`${appOrigin}/artifacts`)
    const second = await context.newPage()
    await second.goto('/tokens')
    await expect(second.getByRole('heading', { name: 'API tokens' })).toBeVisible()
    await second.close()

    await page.getByRole('button', { name: /admin · admin/ }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await page.waitForURL((u) => u.pathname === '/login')
    const after = await page.request.get('/api/v1/me', { headers: { Accept: 'application/json' } })
    expect(after.status()).toBe(401)

    // Another session of the same account is untouched.
    expect((await adminApi.me()).user.username).toBe(admin.username)
  })

  // Not the admin's name: every sign-in attempt counts toward the account's
  // backoff, and the other specs sign in as the admin.
  test('a wrong password is refused with a clear message', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('Username').fill(`nobody-${suffix}`)
    await page.getByLabel('Password', { exact: true }).fill('not-the-password')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page).toHaveURL(/\/login/)
  })
})

test('API tokens are created from the dashboard, work as bearer credentials, and stop working once revoked', async ({ browser }) => {
  const context = await adminContext(browser)
  const page = await context.newPage()
  const name = `dash-token-${suffix}`
  await page.goto('/tokens')
  await page.getByRole('button', { name: 'New token' }).click()
  await page.getByLabel('Name').fill(name)
  await page.getByRole('button', { name: 'Create token' }).click()

  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(`Token “${name}” created`)).toBeVisible()
  // The token appears once, inside the one-line CLI setup command.
  const command = await dialog.getByRole('textbox', { name: 'Setup command' }).inputValue()
  expect(command).toContain(`${appOrigin}/install.sh`)
  const secret = /rdp_[a-z0-9]+/.exec(command)?.[0]
  expect(secret, 'the token inside the setup command').toBeDefined()
  await dialog.getByRole('button', { name: 'I saved it' }).click()

  const bearer = (token: string) => fetch(`${env.appUrl}/api/v1/me`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } })
  const ok = await bearer(secret!)
  expect(ok.status).toBe(200)
  expect(((await ok.json()) as { token_name: string }).token_name).toBe(name)

  const row = page.getByRole('row', { name: new RegExp(name) })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Revoke' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
  await expect(row).toHaveCount(0)
  expect((await bearer(secret!)).status).toBe(401)
  await context.close()
})

test('an emailed invite brings a new user in through the browser', async ({ browser, adminApi }) => {
  const context = await adminContext(browser)
  const page = await context.newPage()
  const email = `invitee-${suffix}@usercontent.test`
  await page.goto('/admin/invites')
  await page.getByRole('button', { name: 'New invite' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Email (optional)').fill(email)
  await dialog.getByLabel('Note').fill(`for ${suffix}`)
  await dialog.getByRole('button', { name: 'Create invite' }).click()
  await expect(dialog.getByText(`Emailed to ${email}`)).toBeVisible()
  await dialog.getByRole('button', { name: 'Done' }).click()

  const mail = await mailpit.waitFor({ to: email, subject: 'You are invited to redrop' })
  expect(mail.From.Address).toBe('redrop@usercontent.test')
  const link = mailpit.links(mail).find((l) => l.startsWith(`${appOrigin}/invite/`))
  expect(link, `an invite link in the mail: ${mail.Text}`).toBeDefined()
  expect(mail.Text).toContain(`for ${suffix}`)

  const username = `invited-${suffix}`
  const password = randomBytes(15).toString('base64url')
  const fresh = await browser.newContext()
  const invited = await fresh.newPage()
  await invited.goto(link!)
  await expect(invited.getByText("You're invited to redrop")).toBeVisible()
  await invited.getByLabel('Username').fill(username)
  await invited.getByLabel('Password', { exact: true }).fill(password)
  await invited.getByLabel('Confirm password').fill(password)
  await invited.getByRole('button', { name: 'Create account' }).click()
  await invited.waitForURL('**/tokens?welcome=1')

  // Signed in as the new user, who is not an administrator.
  const me = await invited.request.get('/api/v1/me', { headers: { Accept: 'application/json' } })
  expect(((await me.json()) as { user: { username: string; role: string } }).user).toMatchObject({ username, role: 'user' })
  const admins = await invited.request.get('/api/v1/admin/users', { headers: { Accept: 'application/json' } })
  expect(admins.status()).toBe(403)

  // The invite is spent: it reports itself invalid and creates no second account.
  const token = link!.split('/').pop()!
  const anon = (await fresh.newPage()).request
  const info = await anon.get(`/api/v1/invites/${token}`, { headers: { Accept: 'application/json' } })
  expect(((await info.json()) as { valid: boolean }).valid).toBe(false)
  const again = await anon.post(`/api/v1/invites/${token}/accept`, {
    headers: { 'X-Redrop-Request': '1' },
    data: { username: `second-${suffix}`, password: randomBytes(15).toString('base64url') },
  })
  expect(again.ok()).toBe(false)

  // The welcome page opens the new-token dialog; close it to reach the menu.
  await invited.keyboard.press('Escape')
  await invited.getByRole('button', { name: new RegExp(username) }).click()
  await invited.getByRole('menuitem', { name: 'Sign out' }).click()
  await invited.waitForURL((u) => u.pathname === '/login')
  await signIn(invited, username, password)
  await expect(invited).toHaveURL(`${appOrigin}/artifacts`)
  await fresh.close()
  await context.close()

  const users = await adminApi.list<ApiUser>('/api/v1/admin/users')
  expect(users.map((u) => u.username)).toContain(username)
})

test('artifact settings, version notes and the access log work in the dashboard', async ({ browser, cli, dir, adminApi }) => {
  const context = await adminContext(browser)
  const page = await context.newPage()
  const path = writeFile(dir, 'report.html', '<!doctype html><title>Dash report</title><h1>version one</h1>')
  const shared = await cli.json<ApiArtifact>(['share', path, '--title', 'Dash report', '--ttl', '1d'])
  writeFile(dir, 'report.html', '<!doctype html><title>Dash report</title><h1>version two</h1>')
  await cli.ok(['update', shared.id, path, '--note', `second pass ${suffix}`])

  // One real visit from a browser, so the access log has a row.
  const visitor = await browser.newContext()
  const view = await visitor.newPage()
  await view.goto(shared.url)
  await expect(view.frameLocator('iframe').getByRole('heading', { name: 'version two' })).toBeVisible()
  await visitor.close()

  await page.goto(`/artifacts/${shared.id}`)
  await expect(page.getByRole('heading', { name: 'Dash report' }).first()).toBeVisible()

  // Settings: turn viewer feedback on and save.
  await page.getByRole('switch', { name: 'Viewer feedback' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled()
  await expect.poll(async () => (await adminApi.artifact(shared.id)).feedback).toBe(true)

  await page.getByRole('tab', { name: /^Versions/ }).click()
  await expect(page.getByText(`second pass ${suffix}`)).toBeVisible()

  await page.getByRole('tab', { name: 'Access log' }).click()
  await expect(page.getByRole('cell', { name: 'view', exact: true }).first()).toBeVisible()
  await context.close()
})

test('admin edits a user\'s quota in the dashboard, and an abuse report goes from the content gate to a revoked link and a digest without the reporter\'s text', async ({
  browser,
  cli,
  dir,
  adminApi,
}) => {
  const context = await adminContext(browser)
  const page = await context.newPage()

  // Admin users page: raise the quota of the invited user (GB, decimal).
  const invitedName = `invited-${suffix}`
  await page.goto('/admin/users')
  const userRow = page.getByRole('row', { name: new RegExp(invitedName) })
  await userRow.getByRole('button', { name: 'User actions' }).click()
  await page.getByRole('menuitem', { name: 'Edit role, quota, status' }).click()
  const edit = page.getByRole('dialog')
  await edit.getByLabel('Storage quota (GB)').fill('2')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toHaveCount(0)
  const updated = (await adminApi.list<ApiUser>('/api/v1/admin/users')).find((u) => u.username === invitedName)
  expect(updated?.quota_bytes).toBe(2_000_000_000)

  // A password-protected link: the gate offers "Report abuse".
  const secretPage = writeFile(dir, 'reported.html', '<!doctype html><title>Reported</title><h1>reported page</h1>')
  const shared = await cli.json<ApiArtifact & { password?: string }>(['share', secretPage, '--title', 'Reported page', '--password-generate'])
  const visitor = await browser.newContext()
  const gate = await visitor.newPage()
  await gate.goto(shared.url)
  await expect(gate.getByRole('heading', { name: 'This link is password protected' })).toBeVisible()
  const [form] = await Promise.all([visitor.waitForEvent('page'), gate.getByRole('link', { name: 'Report abuse' }).click()])
  await form.waitForLoadState()
  expect(new URL(form.url()).origin).toBe(appOrigin)
  await expect(form.getByLabel('Address of the page')).toHaveValue(shared.url)

  const reporterText = `REPORTER-TEXT-${suffix}-do-not-mail`
  await form.getByLabel(/^Details/).fill(reporterText)
  await form.getByLabel(/^Your contact/).fill(`reporter-${suffix}@usercontent.test`)
  await form.getByRole('button', { name: 'Send report' }).click()
  await expect(form.getByText('Thank you')).toBeVisible()
  await visitor.close()

  // The operator's digest names the report, never its text.
  const digest = await mailpit.waitFor({ to: 'owner@usercontent.test', subject: /abuse report/ })
  expect(digest.Subject).toMatch(/^redrop: \d+ new abuse reports?$/)
  const digestBody = `${digest.Text}\n${digest.HTML}`
  expect(digestBody).not.toContain(reporterText)
  expect(digestBody).not.toContain(`reporter-${suffix}`)
  expect(digestBody).not.toContain(slugOf(shared.url))
  expect(mailpit.links(digest).some((l) => l === `${appOrigin}/admin/reports`)).toBe(true)

  // Admin queue: the report is there with its text; revoking kills the link.
  await page.goto('/admin/reports')
  const card = page.locator('div,section,article').filter({ hasText: reporterText }).last()
  await expect(card.getByText(reporterText)).toBeVisible()
  await card.getByRole('button', { name: 'Revoke artifact' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click()
  await expect.poll(async () => (await adminApi.artifact(shared.id)).status).toBe('revoked')

  const reports = await adminApi.list<ApiReport>('/api/v1/admin/reports?status=all')
  const mine = reports.find((r) => r.details === reporterText)
  expect(mine?.status).toBe('resolved')
  const gone = await fetch(shared.url, { headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' } })
  expect(gone.status).toBe(404)
  await context.close()
})
