// Upgrade and rollback compatibility of end-to-end encrypted viewing, in a
// real Chromium profile that outlives server releases (docs/design/
// share-frontend.md, PR 7: "test existing registered workers against both
// versions"). It runs two builds of redrop-server in turn on one disposable
// data dir and port:
//
//   node scripts/e2e-upgrade-browser.mjs config.json
//
// config.json: {old: {server, cli}, new: {server, cli}, work, port}. work is
// a fresh directory for the data dir, CLI config and browser profile; it is
// deleted afterwards. The full link stays in memory and out of the output.
//
// Checked: a worker registered by the old release keeps serving an open old
// viewer after the upgrade; the new viewer reads the key the old helper
// stored and replaces the worker in place at its stable URL; an old viewer
// still open keeps working with the new worker; the new intake works; and
// after a rollback the old viewer reads the key the new code stored, the old
// worker returns, and a new viewer still open keeps working with it.
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from '@playwright/test'
import { launchOptions } from './browser-launch.ts'

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const { work, port } = config
const app = `http://127.0.0.1:${port}`
const contentBase = `http://localhost:${port}`
const RUN_MS = 6 * 60 * 1000
let failed = 0
let link = ''
let content = '' // the artifact's address, http://<slug>.localhost:<port>/
const hide = s => (link ? String(s).replaceAll(link.split('#k=')[1], '<KEY>') : String(s))
const check = (name, ok, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + hide(detail).slice(0, 300) : ''}`)
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---- servers ----
let server = null
let serverLog = ''
async function start(release) {
  serverLog = ''
  server = spawn(config[release].server, ['serve'], {
    env: {
      PATH: process.env.PATH, REDROP_LISTEN: `127.0.0.1:${port}`, REDROP_DATA_DIR: path.join(work, 'data'),
      REDROP_PUBLIC_URL: app, REDROP_CONTENT_URL: contentBase,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout.on('data', d => { serverLog += d })
  server.stderr.on('data', d => { serverLog += d })
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${app}/healthz`)).ok) return } catch { /* starting */ }
    await sleep(100)
  }
  throw new Error(`${release} server did not start`)
}
async function stop() {
  if (!server) return
  const exited = new Promise(r => server.once('exit', r))
  server.kill('SIGTERM')
  await Promise.race([exited, sleep(10000)])
  server = null
}

// ---- the artifact, shared by the old release's CLI ----
async function share() {
  const token = /\/setup\/([A-Za-z0-9_-]+)/.exec(serverLog)?.[1]
  if (!token) throw new Error('no setup link in the server log')
  const headers = { 'Content-Type': 'application/json', 'X-Redrop-Request': '1' }
  const setup = await fetch(`${app}/api/v1/setup`, { method: 'POST', headers, body: JSON.stringify({ token, username: 'admin', password: 'upgrade-check-password' }) })
  const cookie = setup.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  const created = await fetch(`${app}/api/v1/tokens`, { method: 'POST', headers: { ...headers, Cookie: cookie }, body: JSON.stringify({ name: 'upgrade' }) })
  const secret = (await created.json()).secret
  const env = { ...process.env, REDROP_CONFIG: path.join(work, 'cli', 'config.json') }
  mkdirSync(path.join(work, 'cli'), { recursive: true })
  execFileSync(config.old.cli, ['login', '--url', app, '--token-stdin'], { env, input: secret, stdio: ['pipe', 'ignore', 'ignore'] })
  const site = path.join(work, 'site')
  mkdirSync(path.join(site, 'docs'), { recursive: true })
  writeFileSync(path.join(site, 'index.html'), '<!doctype html><title>Upgrade</title><p>upgrade-5521</p><a id="rel" href="docs/two.html">two</a>')
  writeFileSync(path.join(site, 'docs/two.html'), '<!doctype html><title>Two</title><p>two-5522</p><a id="back" href="../index.html">back</a>')
  const out = JSON.parse(execFileSync(config.old.cli, ['share', site, '--e2e', '--json'], { env, stdio: ['ignore', 'pipe', 'ignore'] }).toString())
  link = out.url
  content = `http://${new URL(link).pathname.split('/').pop()}.localhost:${port}/`
}

// ---- browser ----
const frameHas = (page, text) => page.waitForFunction(t => {
  try { return document.getElementById('rd-frame').contentDocument.body.innerText.includes(t) } catch { return false }
}, text, { timeout: 15000 }).then(() => true, () => false)

async function follow(page) {
  await page.goto(link)
  const open = page.locator('#rd-intake-open')
  await open.waitFor({ state: 'visible', timeout: 10000 })
  await open.click()
  return frameHas(page, 'upgrade-5521')
}

// clickInFrame follows a link inside the decrypted page: a request the
// registered worker answers.
async function clickInFrame(page, id, text) {
  await page.frameLocator('#rd-frame').locator('#' + id).click()
  return frameHas(page, text)
}

// workerRelease waits until every live service worker of the profile runs
// one release's code and returns it ("old", "new", "mixed" or "none"). The
// legacy worker script starts with the decryptor, which defines
// self.RedropE2E; the new one defines nothing global. A replaced worker
// lingers in the list until the browser drops it, so this polls.
async function workerRelease(ctx, want) {
  let seen = 'none'
  for (let i = 0; i < 100; i++) {
    const releases = new Set()
    for (const w of ctx.serviceWorkers()) {
      const legacy = await w.evaluate(() => typeof self.RedropE2E === 'object').catch(() => null)
      if (legacy !== null) releases.add(legacy ? 'old' : 'new')
    }
    seen = releases.size === 1 ? [...releases][0] : releases.size ? 'mixed' : 'none'
    if (seen === want) return seen
    await sleep(100)
  }
  return seen
}

const deadline = setTimeout(() => { console.log('FAIL the upgrade run finishes in time'); process.exit(1) }, RUN_MS)
let ctx = null
try {
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  await start('old')
  await share()
  ctx = await chromium.launchPersistentContext(path.join(work, 'profile'), { ...launchOptions('chromium'), reducedMotion: 'reduce' })
  ctx.setDefaultTimeout(15000)

  const oldTab = await ctx.newPage()
  check('old release: the link opens', await follow(oldTab))
  check('old release: its worker is registered', (await workerRelease(ctx, 'old')) === 'old')

  // Upgrade with the old viewer open and the old worker registered.
  await stop()
  await start('new')
  check('upgrade: the open old viewer\'s old worker serves the next page from the new server', await clickInFrame(oldTab, 'rel', 'two-5522'))

  const newTab = await ctx.newPage()
  await newTab.goto(content)
  check('upgrade: the new viewer opens with the key the old helper stored', await frameHas(newTab, 'upgrade-5521'))
  check('upgrade: the worker was replaced in place by the new release', (await workerRelease(ctx, 'new')) === 'new')
  check('upgrade: the old viewer still open keeps working with the new worker', await clickInFrame(oldTab, 'back', 'upgrade-5521'))
  const intakeTab = await ctx.newPage()
  check('upgrade: the full link opens through the new intake and helper', await follow(intakeTab))
  await intakeTab.close()

  // Rollback with the new viewer open and the new worker registered.
  await stop()
  await start('old')
  check('rollback: the open new viewer\'s worker serves the next page', await clickInFrame(newTab, 'rel', 'two-5522'))
  const rollbackTab = await ctx.newPage()
  await rollbackTab.goto(newTab.url())
  check('rollback: the old viewer opens with the key the new code stored', await frameHas(rollbackTab, 'two-5522'))
  check('rollback: the old worker is back at the same URL', (await workerRelease(ctx, 'old')) === 'old')
  check('rollback: the new viewer still open keeps working with the old worker', await clickInFrame(newTab, 'back', 'upgrade-5521'))
} catch (e) {
  check('the upgrade run', false, e && e.stack ? e.stack : String(e))
} finally {
  clearTimeout(deadline)
  if (ctx) await ctx.close().catch(() => {})
  await stop()
  rmSync(work, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
