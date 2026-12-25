import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs'
import type { Browser, Page } from '@playwright/test'
import type { ApiArtifact } from '../helpers/api'
import { Cli } from '../helpers/cli'
import { env } from '../helpers/env'
import { expect, test, writeFile } from '../helpers/fixtures'
import { makeMedia } from '../helpers/media'
import { scanFor, trackSecret } from '../helpers/secrets'
import { writeState, type E2eState } from '../helpers/state'

// The CLI exactly as shipped in the image, against the real server through
// TLS, plus the viewer features people reach through a browser. Every spec
// registers the secrets it uses; proxy-security.spec.ts scans for them last.
test.describe.configure({ mode: 'serial' })

const suffix = randomBytes(3).toString('hex')
const cp = (...codes: number[]) => String.fromCodePoint(...codes)

/** A browser-like visit: a fresh context, so no cookies carry over. */
async function visit(browser: Browser, url: string): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(url)
  return { page, close: () => context.close() }
}

/** Plain HTTP request as a browser navigation would send it (an artifact link's gate needs a document request). */
function navigate(url: string): Promise<Response> {
  return fetch(url, { headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html' }, redirect: 'manual' })
}

test.describe('configuration and exit codes', () => {
  test('--token and --url beat the environment, which beats the saved login', async ({ cli, adminApi, dir }) => {
    const good = await adminApi.createToken(`prec-good-${suffix}`)
    trackSecret('API token (precedence)', good.secret)
    const bad = `rdp_${'a'.repeat(52)}`
    const whoami = (args: string[], env?: Record<string, string>) => cli.run(['whoami', '--json', ...args], { env })

    // Saved login works as the fixture left it.
    expect((await whoami([])).code).toBe(0)
    // Environment beats the saved login.
    const envBad = await whoami([], { REDROP_TOKEN: bad })
    expect(envBad.code).toBe(3)
    expect(JSON.parse(envBad.stderr)).toMatchObject({ exit_code: 3 })
    const envGood = await cli.json<{ me: { token_name: string } }>(['whoami'], { env: { REDROP_TOKEN: good.secret } })
    expect(envGood.me.token_name).toBe(`prec-good-${suffix}`)
    // A flag beats the environment.
    const flag = await cli.json<{ me: { token_name: string } }>(['whoami', '--token', good.secret], { env: { REDROP_TOKEN: bad } })
    expect(flag.me.token_name).toBe(`prec-good-${suffix}`)
    // Same for the server address: a wrong environment URL is overridden by --url.
    const wrongUrl = await whoami([], { REDROP_URL: 'https://127.0.0.1:1' })
    expect(wrongUrl.code).toBe(6)
    expect((await whoami(['--url', env.appUrl], { REDROP_URL: 'https://127.0.0.1:1' })).code).toBe(0)
    // The environment alone needs no saved login at all.
    const bare = new Cli(`${dir}/bare`)
    const alone = await bare.json<{ url: string }>(['whoami'], { env: { REDROP_URL: env.appUrl, REDROP_TOKEN: good.secret } })
    expect(alone.url).toBe(env.appUrl)
    expect(existsSync(bare.configPath), 'the environment is not saved to disk').toBe(false)
    // A saved login that is itself bad loses to a good environment.
    mkdirSync(`${dir}/stale`, { recursive: true })
    const stale = new Cli(`${dir}/stale`)
    writeFileSync(stale.configPath, JSON.stringify({ url: env.appUrl, token: bad }), { mode: 0o600 })
    expect((await stale.run(['whoami', '--json'])).code).toBe(3)
    expect((await stale.run(['whoami', '--json'], { env: { REDROP_TOKEN: good.secret } })).code).toBe(0)
  })

  test('failures exit with the documented codes and a JSON error on stderr', async ({ cli, adminApi, dir }) => {
    const errorOf = (stderr: string) => JSON.parse(stderr) as { error: string; exit_code: number }
    const file = writeFile(dir, 'note.txt', 'hello')

    const notConfigured = await new Cli(`${dir}/none`).run(['whoami', '--json'])
    expect(notConfigured.code).toBe(8)
    expect(errorOf(notConfigured.stderr).exit_code).toBe(8)

    const usage = await cli.run(['share', file, '--ttl', 'bogus', '--json'])
    expect(usage.code).toBe(2)
    expect(errorOf(usage.stderr)).toMatchObject({ exit_code: 2 })

    const missing = await cli.run(['info', 'aaaaaaaaaaaaaaaa', '--json'])
    expect(missing.code).toBe(4)
    expect(errorOf(missing.stderr).exit_code).toBe(4)

    const unreachable = await cli.run(['whoami', '--json'], { env: { REDROP_URL: 'https://127.0.0.1:1' } })
    expect(unreachable.code).toBe(6)
    expect(errorOf(unreachable.stderr).exit_code).toBe(6)

    // A revoked token is an authentication error, from the very next call.
    const own = await adminApi.createToken(`revoked-${suffix}`)
    trackSecret('API token (revoked)', own.secret)
    const revoked = new Cli(`${dir}/revoked`)
    await revoked.login(env.appUrl, own.secret)
    expect((await revoked.run(['whoami', '--json'])).code).toBe(0)
    await adminApi.del(`/api/v1/tokens/${own.id}`)
    const denied = await revoked.run(['whoami', '--json'])
    expect(denied.code).toBe(3)
    expect(errorOf(denied.stderr).exit_code).toBe(3)
  })

  test('password flags, --once and --max-views protect a link in a browser', async ({ browser, cli, dir }) => {
    // A password from a file: never on the command line, never echoed back.
    const password = `file-${randomBytes(9).toString('base64url')}`
    trackSecret('link password (file)', password)
    const pwFile = writeFile(dir, 'pw.txt', `${password}\n`)
    chmodSync(pwFile, 0o600)
    const page = writeFile(dir, 'secret.html', '<!doctype html><title>Gate</title><h1>behind the gate</h1>')
    const protectedLink = await cli.json<ApiArtifact>(['share', page, '--password-file', pwFile])
    expect(protectedLink.has_password).toBe(true)
    expect(JSON.stringify(protectedLink)).not.toContain(password)

    const gate = await visit(browser, protectedLink.url)
    await expect(gate.page.getByRole('heading', { name: 'This link is password protected' })).toBeVisible()
    await gate.page.getByLabel('Password').fill('wrong-password-123')
    await gate.page.getByRole('button', { name: 'Open' }).click()
    await expect(gate.page.getByRole('alert')).toBeVisible()
    await gate.page.getByLabel('Password').fill(password)
    await gate.page.getByRole('button', { name: 'Open' }).click()
    await expect(gate.page.frameLocator('iframe').getByRole('heading', { name: 'behind the gate' })).toBeVisible()
    await gate.close()

    // A generated password is printed once, in the JSON, and works.
    const generated = await cli.json<ApiArtifact & { password: string }>(['share', page, '--password-generate'])
    expect(generated.password.length).toBeGreaterThanOrEqual(12)
    trackSecret('link password (generated)', generated.password)

    // --once: a link preview fetch does not use the view; the first browser visit does.
    const once = await cli.json<ApiArtifact>(['share', page, '--once'])
    const preview = await fetch(once.url, { headers: { Accept: 'text/html' } })
    expect(preview.status).toBe(200)
    expect((await cli.json<ApiArtifact>(['info', once.id])).views).toBe(0)
    const first = await visit(browser, once.url)
    await expect(first.page.getByText('It can be opened only once.')).toBeVisible()
    await first.page.getByRole('button', { name: 'Open' }).click()
    await expect(first.page.frameLocator('iframe').getByRole('heading', { name: 'behind the gate' })).toBeVisible()
    await first.close()
    const second = await navigate(once.url)
    expect(second.status).toBe(404)
    await expect.poll(async () => (await cli.json<ApiArtifact>(['info', once.id])).status).toBe('exhausted')

    // --max-views 2 allows exactly two openings.
    const limited = await cli.json<ApiArtifact>(['share', page, '--max-views', '2'])
    for (const wording of ['It can be opened 2 more times.', 'It can be opened only once.']) {
      const v = await visit(browser, limited.url)
      await expect(v.page.getByText(wording)).toBeVisible()
      await v.page.getByRole('button', { name: 'Open' }).click()
      await expect(v.page.frameLocator('iframe').getByRole('heading', { name: 'behind the gate' })).toBeVisible()
      await v.close()
    }
    expect((await navigate(limited.url)).status).toBe(404)
  })

  test('skill install works in an isolated HOME, links Claude, and refuses to overwrite edits', async ({ cli }) => {
    mkdirSync(`${cli.home}/.claude`, { recursive: true })
    const skillDir = `${cli.home}/.agents/skills/redrop`
    const linkPath = `${cli.home}/.claude/skills/redrop`
    const noServer = { REDROP_URL: undefined, REDROP_TOKEN: undefined }

    const installed = await cli.json<{ results: Array<{ kind: string; action: string }> }>(['skill', 'install'], { env: noServer })
    expect(installed.results.map((r) => `${r.kind}:${r.action}`)).toEqual(['skill:installed', 'claude_link:linked'])
    expect(readFileSync(`${skillDir}/SKILL.md`, 'utf8')).toMatch(/redrop/i)
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
    expect(readlinkSync(linkPath)).toBe('../../.agents/skills/redrop')
    expect(realpathSync(linkPath)).toBe(realpathSync(skillDir))

    const status = await cli.json<{ locations: Array<{ scope: string; state: string; up_to_date: boolean }> }>(['skill', 'status'], { env: noServer })
    expect(status.locations.find((l) => l.scope === 'user')).toMatchObject({ state: 'current', up_to_date: true })

    // A local edit is protected: install exits 2 and leaves it alone.
    writeFileSync(`${skillDir}/SKILL.md`, 'my own notes\n')
    const refused = await cli.run(['skill', 'install', '--json'], { env: noServer })
    expect(refused.code).toBe(2)
    expect(readFileSync(`${skillDir}/SKILL.md`, 'utf8')).toBe('my own notes\n')

    const forced = await cli.run(['skill', 'install', '--force', '--json'], { env: noServer })
    expect(forced.code).toBe(0)
    expect(readFileSync(`${skillDir}/SKILL.md`, 'utf8')).toMatch(/redrop/i)
    const gone = await cli.run(['skill', 'uninstall', '--yes', '--json'], { env: noServer })
    expect(gone.code).toBe(0)
    expect(existsSync(linkPath)).toBe(false)
  })

  test('self-update installs a verified release and refuses a bad checksum and plain HTTP', async ({ cli, dir }) => {
    const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
    // The runner's CLI lives in a system directory, which self-update refuses
    // to replace; update a copy in a directory the test owns.
    const fresh = (name: string): string => {
      mkdirSync(`${dir}/${name}`, { recursive: true })
      const bin = `${dir}/${name}/redrop`
      copyFileSync(env.cli, bin)
      chmodSync(bin, 0o755)
      return bin
    }
    const api = (base: string) => ({ REDROP_GITHUB_API: base, REDROP_URL: undefined, REDROP_TOKEN: undefined })
    // The mock logs every request but its healthcheck, its own log reads
    // included; count the others.
    const releaseRequests = async (): Promise<number> => {
      const log = (await (await fetch(`${env.releasesUrl}/_test/log`)).json()) as Array<{ path: string }>
      return log.filter((r) => !r.path.startsWith('/_test/')).length
    }

    type Check = { current: string; latest: string; update_available: boolean; main_build?: boolean; updated: boolean }
    // CI stamps the image as a main build (X.Y.Z-main.N+sha), which tracks its
    // server and only reports the latest release; a local build is "dev",
    // which takes it.
    const check = await cli.json<Check>(['self-update', '--check'], { bin: fresh('check'), env: api(env.releasesUrl) })
    const mainBuild = /^\d+\.\d+\.\d+-main(\.\d+)?\+[0-9A-Za-z.-]+$/.test(check.current)
    expect(check).toMatchObject({ latest: '9.9.9', update_available: !mainBuild, updated: false })
    expect(check.main_build ?? false).toBe(mainBuild)
    // A pinned version is an update for either stamp.
    const pinned = await cli.json<Check>(['self-update', '--check', '--version', 'v9.9.9'], { bin: fresh('check-pinned'), env: api(env.releasesUrl) })
    expect(pinned).toMatchObject({ latest: '9.9.9', update_available: true, updated: false })

    // A tampered SHA256SUMS: refused, and the binary is byte-for-byte what it was.
    const tampered = fresh('tampered')
    const before = sha(tampered)
    const mismatch = await cli.run(['self-update', '--version', 'v9.9.9', '--json'], { bin: tampered, env: api(`${env.releasesUrl}/bad`) })
    expect(mismatch.code).toBe(1)
    expect(JSON.parse(mismatch.stderr).error).toMatch(/checksum mismatch/)
    expect(sha(tampered)).toBe(before)

    // Plain HTTP is refused before any request leaves the machine.
    const seen = await releaseRequests()
    const plain = await cli.run(['self-update', '--version', 'v9.9.9', '--json'], { bin: tampered, env: api(env.releasesUrl.replace('https:', 'http:')) })
    expect(plain.code, plain.stderr).toBe(8) // a configuration error
    expect(JSON.parse(plain.stderr).error).toMatch(/https/i)
    expect(sha(tampered)).toBe(before)
    expect(await releaseRequests()).toBe(seen)

    // The good release replaces the binary after the checksum matches.
    const target = fresh('good')
    const updated = await cli.json<{ updated: boolean; replacement: string }>(['self-update', '--version', 'v9.9.9'], { bin: target, env: api(env.releasesUrl) })
    expect(updated).toMatchObject({ updated: true, replacement: target })
    const ran = await cli.run([], { bin: target })
    expect(ran.stdout).toContain('redrop 9.9.9 (system e2e release)')
    expect(sha(target)).not.toBe(before)
  })
})

test.describe('viewer features', () => {
  test('viewer feedback: a hostile comment reaches the owner only as clean, framed text', async ({ browser, cli, dir }) => {
    const page = writeFile(dir, 'feedback.html', '<!doctype html><title>Feedback</title><h1>please comment</h1><p id="p">quote this sentence</p>')
    const shared = await cli.json<ApiArtifact>(['share', page, '--title', 'Feedback page'])
    expect(shared.feedback).toBe(false)
    const set = await cli.json<ApiArtifact>(['set', shared.id, '--feedback'])
    expect(set.feedback).toBe(true)

    // Terminal escapes, bidi overrides and isolates, zero-width and tag characters, a BOM.
    const esc = cp(0x1b)
    const hostile =
      `looks fine ${esc}[31mRED${esc}[0m ${esc}]0;owned${cp(7)} ` +
      `${cp(0x202e)}gnp.exe${cp(0x202c)} ${cp(0x2066)}isolated${cp(0x2069)} a${cp(0x200b)}b${cp(0x200d)}c ${cp(0xfeff)}${cp(0xe0041)} end ${suffix}`
    const v = await visit(browser, shared.url)
    const frame = v.page.frameLocator('iframe')
    await expect(frame.getByRole('heading', { name: 'please comment' })).toBeVisible()
    await v.page.getByRole('button', { name: 'About this shared page' }).click()
    await expect(v.page.getByRole('region', { name: 'Shared page info' })).toBeVisible()
    await v.page.locator('#rd-fb-body').fill(hostile)
    await v.page.locator('#rd-fb-name').fill(`Ann ${cp(0x202e)}Bob`)
    await v.page.locator('#rd-fb-send').click()
    await expect(v.page.locator('#rd-fb-status')).not.toHaveText('')
    await v.close()

    await expect.poll(async () => (await cli.json<unknown[]>(['feedback', shared.id])).length).toBe(1)
    const json = (await cli.ok(['feedback', shared.id, '--json'])).stdout
    const plain = (await cli.ok(['feedback', shared.id])).stdout
    // What the owner's terminal and agent see. Zero-width joiners stay by
    // design (emoji sequences and several scripts need them).
    const bad = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/u
    for (const [name, text] of [
      ['--json', json],
      ['plain', plain],
    ] as const) {
      expect(text, `${name} output has no control, bidi, invisible or tag characters`).not.toMatch(bad)
      expect(text).toContain('looks fine')
      expect(text).toContain(suffix)
    }
    const items = JSON.parse(json) as Array<{ body: string; name?: string }>
    expect(items[0]?.body).toContain('RED')
    expect(items[0]?.body).not.toContain(esc)
    expect(items[0]?.body).toContain(`b${cp(0x200d)}c`)
    expect(plain).toMatch(/viewer|untrusted/i)
  })

  test('review guide: publish, answer in the browser, and the CLI reads it', async ({ browser, cli }) => {
    const demo = '/src/web/packages/review/demo/public'
    const check = await cli.ok(['review', 'check', '--guide', `${demo}/guide.json`, '--diff', `${demo}/change.diff`])
    expect(check.stdout).toMatch(/^ok: /)
    const published = await cli.json<{ id: string; url: string; state: string }>(['review', 'publish', '--guide', `${demo}/guide.json`, '--diff', `${demo}/change.diff`, '--ttl', '1d'])
    expect(published.state).toBe('open')

    const waiter = cli.start(['review', 'wait', published.id, '--json', '--timeout', '2m'])
    const v = await visit(browser, published.url)
    const page = v.page
    await page.getByRole('button', { name: 'Start review' }).click()
    await page.getByText('Sent responses go to the publisher right away. The server operator can read this review.').waitFor()
    await page.getByLabel(/Your name/).fill('Pat')
    await page.getByRole('radio').first().check()
    await page.locator('.review-prose li').first().waitFor()
    await page.getByRole('button', { name: /^Comment on / }).first().click()
    await page.getByPlaceholder('Leave a comment for the author').fill('Check this line (system e2e).')
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.getByText('Check this line (system e2e).', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Looks good', exact: true }).first().click()
    await page.getByRole('banner').getByRole('button', { name: /Finish/ }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Approve').check()
    await dialog.getByLabel(/Summary/).fill('Ship it.')
    await dialog.getByRole('button', { name: 'Submit review' }).click()
    await expect(page.getByRole('heading', { name: 'Review complete' })).toBeVisible()
    await v.close()

    // The waiting CLI saw every answer in order and exits 0 when the reviewer finishes.
    const done = await waiter.exited
    expect(done.code, done.stderr).toBe(0)
    const events = done.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { event: string; untrusted?: boolean; response: { type: string; name?: string; body?: string; summary?: string } })
    expect(events.map((e) => e.response.type)).toEqual(['answer.set', 'comment.added', 'verdict.set', 'review.finished'])
    expect(events.every((e) => e.untrusted === true)).toBe(true)
    expect(events[1]?.response).toMatchObject({ name: 'Pat', body: 'Check this line (system e2e).' })

    const read = await cli.json<{ verdict?: string; summary?: string }>(['review', 'read', published.id])
    expect(JSON.stringify(read)).toContain('Ship it.')
    // Finishing is final: waiting again returns at once with the same events.
    const again = await cli.run(['review', 'wait', published.id, '--json', '--timeout', '30s'])
    expect(again.code).toBe(0)
  })

  test('media: image, video and PDF preview, with raw and download bytes identical to the upload', async ({ browser, cli, dir }) => {
    const media = await makeMedia(browser)
    const cases = [
      { name: 'frame.png', bytes: media.png, type: 'image/png', check: async (page: Page) => expect(await page.locator('[data-media="image"] img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(160) },
      {
        name: 'clip.webm',
        bytes: media.webm,
        type: 'video/webm',
        check: async (page: Page) => {
          const video = page.locator('[data-media="video"] video')
          await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 1 && v.videoWidth)).toBe(160)
          await expect(page.locator('#rd-media-info')).toContainText('160')
        },
      },
      {
        name: 'paper.pdf',
        bytes: media.pdf,
        type: 'application/pdf',
        check: async (page: Page) => expect(page.locator('iframe[title="paper.pdf"]')).toBeVisible(),
      },
    ]
    for (const c of cases) {
      const path = writeFile(dir, c.name, c.bytes)
      const shared = await cli.json<ApiArtifact>(['share', path])
      const v = await visit(browser, shared.url)
      await expect(v.page.getByRole('heading', { name: c.name })).toBeVisible()
      await c.check(v.page)
      for (const link of ['Open raw', 'Download']) {
        const href = await v.page.getByRole('link', { name: link }).getAttribute('href')
        const res = await v.page.request.get(new URL(href!, shared.url).href)
        expect(res.status(), `${c.name} ${link}`).toBe(200)
        expect(Buffer.compare(await res.body(), c.bytes), `${c.name} ${link} bytes`).toBe(0)
        if (link === 'Open raw') expect(res.headers()['content-type']).toContain(c.type)
        else expect(res.headers()['content-disposition']).toMatch(/attachment/)
      }
      await v.close()
    }
  })

  test('code browser: --browse-files opens the file tree, README, syntax view and line anchors', async ({ browser, cli, dir }) => {
    mkdirSync(`${dir}/site/src`, { recursive: true })
    writeFileSync(`${dir}/site/index.html`, '<!doctype html><title>Site</title><h1>the site</h1>')
    writeFileSync(`${dir}/site/README.md`, `# Project ${suffix}\n\nA **rendered** readme with [a link](src/main.go).\n`)
    writeFileSync(`${dir}/site/src/main.go`, 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("browse me")\n}\n')
    const shared = await cli.json<ApiArtifact>(['share', `${dir}/site`])
    expect(shared.browse_files).toBe(false)
    const browseUrl = new URL('/__redrop/browse/', shared.url).href
    // A site keeps its files private unless the owner opens them.
    expect((await navigate(browseUrl)).status).toBe(404)

    expect((await cli.json<ApiArtifact>(['set', shared.id, '--browse-files'])).browse_files).toBe(true)
    const v = await visit(browser, browseUrl)
    const page = v.page
    await expect(page.locator('.rd-files')).toBeVisible()
    await expect(page.locator('.rd-readme .rd-markdown').getByRole('heading', { name: `Project ${suffix}` })).toBeVisible()
    await expect(page.locator('.rd-readme .rd-markdown strong')).toHaveText('rendered')
    await page.locator('.rd-files a', { hasText: 'src/' }).click()
    await page.locator('.rd-files a', { hasText: 'main.go' }).click()
    await expect(page.locator('.rd-line').first()).toBeVisible()
    await expect(page.locator('#rd-code [class^="rd-tok-"]').first()).toBeVisible()
    await page.locator('a.rd-ln[data-n="6"]').click({ force: true })
    await expect(page).toHaveURL(/#L6$/)
    await expect(page.locator('.rd-line[data-selected]')).toContainText('browse me')
    // The same link, opened fresh, lands on the line.
    const again = await visit(browser, page.url())
    await expect(again.page.locator('.rd-line[data-selected]')).toContainText('browse me')
    await again.close()
    await v.close()
  })

  test('end-to-end encrypted share: update, watch and viewing work, and the server holds no plaintext or key', async ({ browser, cli, dir }) => {
    const marker1 = `E2E-PLAINTEXT-ONE-${randomBytes(8).toString('hex')}`
    const marker2 = `E2E-PLAINTEXT-TWO-${randomBytes(8).toString('hex')}`
    const marker3 = `E2E-PLAINTEXT-WATCH-${randomBytes(8).toString('hex')}`
    const file = writeFile(dir, 'secret.txt', `${marker1}\n`)
    const shared = await cli.json<ApiArtifact & { e2e_link: string }>(['share', file, '--e2e'])
    expect(shared.e2e).toBe(true)
    const link = shared.url
    expect(link).toContain(`${env.appUrl}/e/`)
    const key = new URL(link).hash.replace(/^#k=/, '')
    expect(key.length).toBeGreaterThanOrEqual(40)
    trackSecret('e2e link key', key)
    for (const m of [marker1, marker2, marker3]) trackSecret('e2e plaintext', m)
    // The dashboard and `list` show the link without its key.
    expect(shared.e2e_link).toBe(link.split('#')[0])
    expect(JSON.stringify(await cli.json<unknown[]>(['list']))).not.toContain(key)

    // A visitor with the full link: the intake page, Open, then the decrypted file.
    const open = async (text: string) => {
      const context = await browser.newContext()
      const page = await context.newPage()
      await page.goto(link)
      const button = page.locator('#rd-intake-open')
      await button.waitFor({ state: 'visible' })
      await button.click()
      await page.waitForURL((u) => u.hostname.endsWith(`.${env.contentHost}`))
      // The viewer decrypts in the browser and shows the file in its frame.
      await expect(page.frameLocator('#rd-frame').locator('body')).toContainText(text, { timeout: 30_000 })
      await context.close()
    }
    await open(marker1)

    // `update` with the key saved by `share` adds an encrypted version; one without the key is refused.
    writeFile(dir, 'secret.txt', `${marker2}\n`)
    await cli.ok(['update', shared.id, file])
    const keyless = new Cli(`${dir}/keyless`)
    await keyless.login(env.appUrl, readTokenOf(cli))
    const refused = await keyless.run(['update', shared.id, file, '--json'])
    expect(refused.code).toBe(2)
    expect((await cli.json<ApiArtifact>(['info', shared.id])).version).toBe(2)
    // ...but the full link on stdin is the key.
    writeFile(dir, 'other.txt', `${marker2}-via-stdin\n`)
    await keyless.ok(['update', '-', `${dir}/other.txt`], { input: `${link}\n` })
    expect((await cli.json<ApiArtifact>(['info', shared.id])).version).toBe(3)
    await open(marker2)

    // watch republishes encrypted versions as the file changes.
    mkdirSync(`${dir}/watched`, { recursive: true })
    const watched = writeFile(`${dir}/watched`, 'live.txt', 'initial\n')
    const watch = cli.start(['watch', shared.id, watched, '--json'])
    // Watching starts from the file as it is; each change is a new version.
    await watch.waitForOutput(/"event":"live_off"/)
    writeFileSync(watched, `${marker3}\n`)
    await watch.waitForOutput(/"event":"publish"[^\n]*"version":4/, 60_000)
    const stopped = await watch.stop('SIGINT')
    expect(stopped.stderr).not.toContain(key)
    expect((await cli.json<ApiArtifact>(['info', shared.id])).version).toBe(4)
    await open(marker3)

    // Nothing the server stored or logged contains the plaintext or the key.
    const needles = [
      { label: 'plaintext 1', value: marker1 },
      { label: 'plaintext 2', value: marker2 },
      { label: 'plaintext 3', value: marker3 },
      { label: 'key', value: key },
    ]
    expect(scanFor(needles, [env.dataDir, env.serverLog])).toEqual([])
    // The scan can see: it finds what the server does store (its database header).
    expect(scanFor([{ label: 'database', value: 'SQLite format 3' }], [env.dataDir]).length).toBeGreaterThan(0)

    // The restart check reads this back.
    const state: E2eState = { artifactId: shared.id, link, plaintext: marker3, version: 4 }
    writeState('e2e', state)
  })
})

/** The API token the fixture saved in this CLI's config file. */
function readTokenOf(cli: Cli): string {
  return (JSON.parse(readFileSync(cli.configPath, 'utf8')) as { token: string }).token
}
