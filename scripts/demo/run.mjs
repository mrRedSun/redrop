// Owns only processes and state created by this run. All writes go through
// the production HTTP API/CLI; no fixture endpoints or database access.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { createServer as tcpServer } from 'node:net'
import { chmod, mkdtemp, mkdir, readFile, readdir, stat, rm, writeFile, open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { makeMedia } from './media.mjs'

const root = process.cwd(), mode = process.argv[2]
assert(['serve', 'screenshots', 'check'].includes(mode), 'invalid demo mode')
const work = await mkdtemp(path.join(tmpdir(), 'redrop-demo-'))
// Keep caches and browser sockets separate from private state. A sandbox
// wrapper may switch UID and grant traverse-only access to profile ancestors;
// nesting TMPDIR under the private work directory would then deny socket writes.
const scratch = await mkdtemp(path.join(tmpdir(), 'redrop-demo-tmp-'))
await chmod(scratch, 0o1777)
const children = new Set()
let target, stopping = false
const cleanEnv = { ...process.env, TMPDIR: scratch, REDROP_CONFIG: path.join(work, 'cli.json'), TZ: 'UTC' }

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const force = setTimeout(() => child.kill('SIGKILL'), 5000)
  try { await exited } finally { clearTimeout(force) }
}
async function cleanup() {
  if (stopping) return
  stopping = true
  await Promise.all([...children].map(stop))
  if (target) await new Promise(resolve => target.close(resolve))
  await Promise.all([work, scratch].map(dir => rm(dir, { recursive: true, force: true })))
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { void cleanup().then(() => process.exit(0)) })

function start(command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, env: cleanEnv, stdio: ['ignore', 'pipe', 'pipe'], ...options })
  children.add(child)
  child.on('exit', () => children.delete(child))
  child.on('error', () => children.delete(child))
  return child
}
async function command(command, args, options = {}) {
  const child = start(command, args, options)
  let stdout = '', stderr = ''
  // Cap diagnostics, including command arguments: encrypted links never go there.
  child.stdout?.on('data', chunk => { stdout = (stdout + chunk).slice(-1000000) })
  child.stderr?.on('data', chunk => { stderr = (stderr + chunk).slice(-4000) })
  const timer = setTimeout(() => child.kill('SIGTERM'), 180000)
  try {
    const [code] = await once(child, 'exit')
    if (code !== 0) throw new Error(`${path.basename(command)} ${args[0]} failed (${code}): ${stderr}`)
    return stdout
  } finally { clearTimeout(timer) }
}
async function freePort() {
  const socket = tcpServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(resolve => socket.close(resolve))
  return port
}

try {
  console.log('Building the demo server, CLI and embedded frontend...')
  await command('npm', ['run', 'build'], { cwd: path.join(root, 'web') })
  await command('go', ['build', '-o', path.join(work, 'server'), './cmd/redrop-server'])
  await command('go', ['build', '-o', path.join(work, 'redrop'), './cmd/redrop'])
  const port = await freePort(), app = `http://127.0.0.1:${port}`, content = `http://localhost:${port}`
  const log = await open(path.join(work, 'server.log'), 'w', 0o600)
  const server = start(path.join(work, 'server'), ['serve'], {
    env: { ...cleanEnv, REDROP_LISTEN: `127.0.0.1:${port}`, REDROP_PUBLIC_URL: app,
      REDROP_CONTENT_URL: content, REDROP_DATA_DIR: path.join(work, 'data'),
      REDROP_CLI_DIR: work, REDROP_DEFAULT_TTL: 'never', REDROP_EXPIRED_RETENTION: '1d' },
    stdio: ['ignore', log.fd, log.fd],
  })
  await log.close()
  let setup
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error('Demo server exited. Check the local configuration/build.')
    setup = (await readFile(path.join(work, 'server.log'), 'utf8')).match(/\/setup\/([A-Za-z0-9_-]+)/)?.[1]
    if (setup) {
      try { if ((await fetch(app + '/healthz')).ok) break } catch { /* startup */ }
    }
    await delay(100)
  }
  assert(setup, 'server did not produce a bootstrap link in 10 seconds')

  async function api(route, body, cookie = '', method = 'POST') {
    const response = await fetch(app + '/api/v1' + route, {
      method, headers: { 'Content-Type': 'application/json', 'X-Redrop-Request': '1', Origin: app, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000),
    })
    assert(response.ok, `${route}: HTTP ${response.status}: ${(await response.clone().text()).slice(0, 500)}`)
    return { value: await response.json(), cookie: response.headers.getSetCookie().map(v => v.split(';')[0]).join('; ') }
  }
  const password = 'demo-garden-only-2026'
  const admin = await api('/setup', { token: setup, username: 'demo-admin', password })
  const sessions = { 'demo-admin': admin.cookie }
  for (const username of ['demo-gardener', 'demo-reviewer']) {
    const { value: invite } = await api('/admin/invites', { note: `Fictional ${username}`, role: 'user' }, admin.cookie)
    const token = new URL(invite.url).pathname.split('/').pop()
    sessions[username] = (await api(`/invites/${token}/accept`, { username, password })).cookie
  }
  const owner = sessions['demo-gardener']
  const { value: token } = await api('/tokens', { name: 'Garden notebook agent' }, owner)
  await api('/tokens', { name: 'Weekly report job' }, owner)
  await api('/tokens', { name: 'Local development' }, admin.cookie)
  const cliEnv = { ...cleanEnv, REDROP_URL: app, REDROP_TOKEN: token.secret }
  const cli = (...args) => command(path.join(work, 'redrop'), args, { env: cliEnv })
  const c = path.join(root, 'scripts/demo/content'), artifacts = {}
  const share = async (name, file, ...flags) => {
    artifacts[name] = JSON.parse(await cli('share', file, ...flags, '--json'))
    // Storage timestamps have second precision. Separate creations so the
    // dashboard's newest-first ordering never depends on ties or random IDs.
    await delay(1050)
    return artifacts[name]
  }
  await mkdir(path.join(work, 'media'))
  await makeMedia(path.join(work, 'media'))
  const reportHTML = await readFile(path.join(c, 'report.html'), 'utf8')
  await writeFile(path.join(work, 'report-v1.html'), reportHTML.replace('Next experiment', 'Next question').replace('Weekly garden visits keep growing', 'A first look at garden visits'))
  await writeFile(path.join(work, 'report-v2.html'), reportHTML.replace('Try one evening session each week.', 'Try evening sessions.'))
  const report = await share('report', path.join(work, 'report-v1.html'), '--title', 'Spring garden review', '--feedback', '--old-versions', '--note', 'First six months of the pilot')
  await cli('update', report.id, path.join(work, 'report-v2.html'), '--note', 'Add the monthly visit breakdown')
  await cli('update', report.id, path.join(c, 'report.html'), '--note', 'Clarify the evening-session experiment')
  await share('site', path.join(c, 'site'), '--title', 'Open garden / visitor guide', '--browse-files')
  await share('markdown', path.join(c, 'notes.md'), '--title', 'Research notes / April plans')
  await share('image', path.join(c, 'poster.png'), '--title', 'Open garden / poster')
  await share('media', path.join(work, 'media/garden-chord.wav'), '--title', 'Garden sessions / opening chord')
  await share('pdf', path.join(work, 'media/spring-review.pdf'), '--title', 'Spring review / printable brief')
  await share('code', path.join(c, 'source'), '--title', 'Fieldnotes / visit counter')
  await share('password', path.join(c, 'notes.md'), '--title', 'Committee briefing / password required', '--password', 'garden-review')
  await share('limited', path.join(c, 'poster.png'), '--title', 'Print proof / three visits', '--max-views', '3')
  await share('expired', path.join(c, 'notes.md'), '--title', 'Winter planning / expired', '--ttl', '1s')
  await share('e2e', path.join(c, 'notes.md'), '--title', 'Private committee notes', '--e2e')

  // Node's DNS need not resolve *.localhost. Route through loopback with the
  // actual artifact Host, exactly like a local reverse proxy would.
  async function visit(url, { body, ip = '192.0.2.40', agent = 'Mozilla/5.0 DemoBrowser/1.0' } = {}) {
    const u = new URL(url)
    // fetch intentionally overrides Host in Node 24, so use http.request.
    await new Promise((resolve, reject) => {
      const req = request(app + u.pathname + u.search, {
        method: body ? 'POST' : 'GET', headers: { Host: u.host, Origin: u.origin,
          'Content-Type': 'application/json', 'X-Forwarded-For': ip, 'User-Agent': agent },
        signal: AbortSignal.timeout(15000),
      }, response => {
        response.resume()
        response.on('end', () => response.statusCode >= 200 && response.statusCode < 300
          ? resolve() : reject(new Error(`demo visit: HTTP ${response.statusCode}`)))
        response.on('error', reject)
      })
      req.on('error', reject)
      req.end(body ? JSON.stringify(body) : undefined)
    })
  }
  await visit(report.url)
  await visit(report.url, { ip: '198.51.100.24', agent: 'Mozilla/5.0 DemoBrowser/2.0' })
  await visit(report.url, { ip: '203.0.113.18', agent: 'Slackbot-LinkExpanding 1.0' })
  for (const comment of [
    { name: 'Demo reviewer', body: 'The monthly breakdown makes the trend much clearer. Can we try Thursday evenings first?', quote: { exact: 'Try one evening session each week.', prefix: '', suffix: '' } },
    { name: 'Demo volunteer', body: 'The welcome sheet is ready to print. I will bring copies on Saturday.' },
  ]) await visit(report.url + '__redrop/feedback', { body: { ...comment, version: 3, page: '/' } })
  await api('/reports', { url: artifacts.site.url, category: 'other', details: 'Fictional moderation exercise: please review whether this outdated opening time should stay published.' })

  // A real CLI tunnel to a loopback-only app. No DNS service or public relay.
  target = createServer(async (request, response) => {
    const file = { '/': 'index.html', '/visit.html': 'visit.html', '/style.css': 'style.css' }[request.url]
    if (!file) { response.writeHead(404).end(); return }
    response.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : 'text/html')
    response.end(await readFile(path.join(c, 'site', file)))
  })
  target.listen(0, '127.0.0.1'); await once(target, 'listening')
  const tunnel = start(path.join(work, 'redrop'), ['tunnel', String(target.address().port), '--title', 'Open garden / live preview', '--json'], { env: cliEnv })
  await new Promise((resolve, reject) => {
    let pending = ''
    const timeout = setTimeout(() => reject(new Error('local tunnel did not connect in 15 seconds')), 15000)
    tunnel.once('exit', () => { clearTimeout(timeout); reject(new Error('local tunnel exited')) })
    tunnel.stderr.on('data', () => {})
    tunnel.stdout.on('data', chunk => {
      pending += chunk
      let newline
      while ((newline = pending.indexOf('\n')) !== -1) {
        const event = JSON.parse(pending.slice(0, newline)); pending = pending.slice(newline + 1)
        if (event.event === 'tunnel') artifacts.tunnel = event
        if (event.event === 'online') { clearTimeout(timeout); resolve() }
      }
    })
  })
  await visit(artifacts.tunnel.url)
  await delay(1050) // keep the following CLI publication's ordering stable too

  // Keep an unmodified transcript of real CLI output, not an invented session.
  const transcript = '$ redrop share ./report.html --title "Spring garden review / CLI demo" --feedback\n' +
    await cli('share', path.join(c, 'report.html'), '--title', 'Spring garden review / CLI demo', '--feedback')
  // Wait for the intentionally short-lived example, not a machine-dependent
  // assumption about how long seeding takes.
  for (let attempt = 0; attempt < 30; attempt++) {
    const expired = JSON.parse(await cli('info', artifacts.expired.id, '--json'))
    if (expired.status === 'expired') break
    await delay(100)
  }
  assert.equal(JSON.parse(await cli('info', artifacts.expired.id, '--json')).status, 'expired')
  const manifest = { app, content, artifacts, sessions, password, clock: new Date().toISOString(), transcript }
  const fixture = path.join(work, 'demo.json')
  await writeFile(fixture, JSON.stringify(manifest), { mode: 0o600 })
  console.log(`Demo ready: ${app}\nLogins: demo-admin, demo-gardener, demo-reviewer\nPassword: ${password}\nProtected share password: garden-review`)
  console.log(`Viewer: ${report.url}\nCode: ${artifacts.code.url}__redrop/browse/\nTunnel: ${artifacts.tunnel.url}`)
  // Do not print the encrypted key, API tokens or bootstrap link.
  if (mode === 'serve') {
    console.log(`Encrypted share: ${artifacts.e2e.url}`)
    console.log('The encrypted link is a throwaway demo secret. Do not copy it into commits or logs.')
    console.log('Ctrl-C stops this demo and removes its temporary data.')
    await once(server, 'exit')
    if (!stopping) throw new Error('Demo server stopped unexpectedly')
  } else {
    console.log(mode === 'screenshots' ? 'Running screenshot tests and writing docs/images/*.png...' : 'Running screenshot assertions only; images are not written...')
    const child = start('node', ['node_modules/@playwright/test/cli.js', 'test', '--config', 'demo/playwright.config.mjs'], {
      cwd: path.join(root, 'web'), env: { ...cleanEnv, REDROP_DEMO_FIXTURE: fixture,
        REDROP_DEMO_CAPTURE: mode === 'screenshots' ? '1' : '0', REDROP_DEMO_RESULTS: path.join(work, 'results') }, stdio: 'inherit',
    })
    const [code] = await once(child, 'exit')
    assert.equal(code, 0, 'demo screenshot tests failed')
    if (mode === 'screenshots') {
      const images = path.join(root, 'docs/images')
      const pngs = (await readdir(images)).filter(name => name.endsWith('.png')).map(name => path.join(images, name))
      try {
        await command('oxipng', ['-o', '2', '--strip', 'safe', ...pngs])
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        console.log('oxipng is not installed; using Chromium PNG compression.')
      }
      const bytes = (await Promise.all(pngs.map(file => stat(file)))).reduce((sum, file) => sum + file.size, 0)
      assert(bytes <= 6 * 1024 * 1024, 'README PNGs exceed the 6 MiB budget; reduce capture sizes')
      console.log(`${pngs.length} screenshots, ${(bytes / 1024 / 1024).toFixed(2)} MiB total.`)
    }
  }
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally { await cleanup() }
