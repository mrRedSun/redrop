// A stand-in for the GitHub releases API and asset downloads, for the "proxy"
// profile. No dependencies; it sits behind Caddy at https://releases.redrop.test.
//
// `REDROP_GITHUB_API=https://releases.redrop.test redrop self-update` reads
// /repos/mrRedSun/redrop/releases/latest, then downloads the CLI asset for its
// platform and SHA256SUMS. The asset is a tiny shell script that identifies
// itself, so the suite can run what self-update installed.
//
// Under /bad the same release lists wrong checksums, which the CLI must refuse.
//
//   RELEASES_BASE  public base URL used in download links (default https://releases.redrop.test)
//   RELEASES_TAG   the release's tag (default v9.9.9)
//   PORT           listen port (default 9001)
//
//   GET /_test/log  the requests the server handled, newest last; the Docker
//                   healthcheck's GET /healthz is left out
import crypto from 'node:crypto'
import http from 'node:http'

const base = (process.env.RELEASES_BASE ?? 'https://releases.redrop.test').replace(/\/$/, '')
const tag = process.env.RELEASES_TAG ?? 'v9.9.9'
const repo = 'mrRedSun/redrop'
const port = Number(process.env.PORT ?? 9001)

const BINARY_MARKER = 'redrop-system-e2e-release-binary'
const binary = Buffer.from(`#!/bin/sh\n# ${BINARY_MARKER} ${tag}\necho "redrop ${tag.slice(1)} (system e2e release)"\n`)
const digest = crypto.createHash('sha256').update(binary).digest('hex')
const platforms = ['linux-amd64', 'linux-arm64']
const assets = platforms.map((p) => `redrop-${p}`)

const log = []
const record = (entry) => log.push({ at: new Date().toISOString(), ...entry })

function release(prefix) {
  const url = (name) => `${base}${prefix}/download/${tag}/${name}`
  return {
    tag_name: tag,
    name: `redrop ${tag}`,
    prerelease: false,
    assets: [...assets, 'SHA256SUMS'].map((name) => ({ name, browser_download_url: url(name) })),
  }
}

function sums(wrong) {
  const d = wrong ? crypto.createHash('sha256').update('not the binary').digest('hex') : digest
  return assets.map((name) => `${d}  ${name}\n`).join('')
}

function send(res, status, body, type) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(body)
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', base)
  let path = url.pathname
  let prefix = ''
  let wrong = false
  if (path === '/bad' || path.startsWith('/bad/')) {
    prefix = '/bad'
    wrong = true
    path = path.slice('/bad'.length) || '/'
  }
  // The healthcheck polls every 2s; logging it would race request counts.
  if (req.method === 'GET' && url.pathname === '/healthz') return send(res, 200, 'ok\n', 'text/plain')
  record({ method: req.method, path: url.pathname, bad: wrong })
  if (req.method !== 'GET') return send(res, 405, 'method not allowed\n', 'text/plain')
  if (path === '/_test/log') return send(res, 200, JSON.stringify(log), 'application/json')
  if (path === `/repos/${repo}/releases/latest` || path === `/repos/${repo}/releases/tags/${tag}`) {
    return send(res, 200, JSON.stringify(release(prefix)), 'application/json')
  }
  if (path === `/download/${tag}/SHA256SUMS`) return send(res, 200, sums(wrong), 'text/plain')
  const m = /^\/download\/([^/]+)\/(redrop-[a-z0-9-]+)$/.exec(path)
  if (m && m[1] === tag && assets.includes(m[2])) return send(res, 200, binary, 'application/octet-stream')
  send(res, 404, JSON.stringify({ message: 'Not Found' }), 'application/json')
})

server.listen(port, '0.0.0.0', () => console.log(`mock-releases ${base} (${tag}) listening on :${port}`))
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)))
