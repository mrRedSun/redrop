import { once } from 'node:events'
import { open, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Stable URLs in captures, without DNS or TLS overrides. Fail if occupied.
export const demoPort = 47853

const loopbackHost = '127.0.0.1'

function occupiedPortError(cause) {
  return new Error(
    `Demo port is unavailable (${cause.code ?? cause.message}). Check that loopback port ${demoPort} is free.`,
    { cause },
  )
}

// Fail before building or contacting anything. This cannot close the window
// before the server binds, so waitForSetup still verifies the responder.
export async function assertDemoPortFree() {
  const probe = createServer()
  try {
    probe.listen(demoPort, loopbackHost)
    await once(probe, 'listening')
  } catch (error) {
    throw occupiedPortError(error)
  }
  probe.close()
  await once(probe, 'close')
}

export async function buildDemo(runtime) {
  console.log('Building the demo server, CLI and embedded frontend...')
  await runtime.command('npm', ['run', 'build'], {
    cwd: path.join(runtime.root, 'web'),
  })
  await runtime.command('go', [
    'build',
    '-o',
    path.join(runtime.work, 'server'),
    './cmd/redrop-server',
  ])
  await runtime.command('go', [
    'build',
    '-o',
    path.join(runtime.work, 'redrop'),
    './cmd/redrop',
  ])
}

export async function bootDemo(runtime) {
  const app = `http://${loopbackHost}:${demoPort}`
  const content = `http://localhost:${demoPort}`
  const logPath = path.join(runtime.work, 'server.log')
  const log = await open(logPath, 'w', 0o600)
  let server
  try {
    server = runtime.start(path.join(runtime.work, 'server'), ['serve'], {
      env: {
        ...runtime.env,
        REDROP_LISTEN: `127.0.0.1:${demoPort}`,
        REDROP_PUBLIC_URL: app,
        REDROP_CONTENT_URL: content,
        REDROP_DATA_DIR: path.join(runtime.work, 'data'),
        REDROP_CLI_DIR: runtime.work,
        REDROP_DEFAULT_TTL: 'never',
        REDROP_EXPIRED_RETENTION: '1d',
      },
      stdio: ['ignore', log.fd, log.fd],
    })
  } finally {
    await log.close()
  }
  const setupToken = await waitForSetup(server, app, logPath)
  return { app, content, server, setupToken }
}

// redrop answers /healthz with a text/plain "ok" line (internal/httpapi/routes.go).
// Another service on the port must not pass for it, even with a 200.
export async function isRedropHealth(response) {
  if (response.status !== 200) return false
  const type = response.headers.get('content-type') ?? ''
  if (!type.startsWith('text/plain')) return false
  const body = await response.text()
  return body === 'ok\n'
}

async function waitForSetup(server, app, logPath) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error(
        `Demo server exited. Check the build and that loopback port ${demoPort} is free.`,
      )
    }
    const log = await readFile(logPath, 'utf8')
    const setupToken = log.match(/\/setup\/([A-Za-z0-9_-]+)/)?.[1]
    if (setupToken) {
      try {
        const response = await fetch(app + '/healthz', {
          signal: AbortSignal.timeout(1000),
        })
        if (await isRedropHealth(response)) return setupToken
      } catch {
        // The bootstrap link can be logged before the listener is ready.
      }
    }
    await delay(100)
  }
  throw new Error(
    'Demo server did not become healthy with a bootstrap link in 10 seconds',
  )
}
