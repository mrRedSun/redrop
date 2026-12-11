import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

export async function startTunnel(runtime, cliEnv) {
  const siteDirectory = path.join(runtime.root, 'scripts/demo/content/site')
  const target = createServer(async (request, response) => {
    const filename = {
      '/': 'index.html',
      '/visit.html': 'visit.html',
      '/style.css': 'style.css',
    }[request.url]
    if (!filename) {
      response.writeHead(404).end()
      return
    }
    try {
      const content = await readFile(path.join(siteDirectory, filename))
      response.setHeader(
        'Content-Type',
        filename.endsWith('.css') ? 'text/css' : 'text/html',
      )
      response.end(content)
    } catch {
      response.writeHead(500).end()
    }
  })
  runtime.ownListener(target)
  target.listen(0, '127.0.0.1')
  await once(target, 'listening')
  const tunnel = runtime.start(
    path.join(runtime.work, 'redrop'),
    [
      'tunnel',
      String(target.address().port),
      '--title',
      'Open garden / live preview',
      '--json',
    ],
    { env: cliEnv },
  )
  return waitForTunnel(tunnel)
}

async function waitForTunnel(tunnel) {
  let pending = ''
  let artifact
  tunnel.stderr.resume()
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      finish(new Error('local tunnel did not connect in 15 seconds'))
    }, 15000)
    const onExit = () => finish(new Error('local tunnel exited'))
    const onData = (chunk) => {
      pending += chunk
      let newline
      try {
        while ((newline = pending.indexOf('\n')) !== -1) {
          const event = JSON.parse(pending.slice(0, newline))
          pending = pending.slice(newline + 1)
          if (event.event === 'tunnel') artifact = event
          if (event.event === 'online') {
            if (!artifact)
              throw new Error('local tunnel connected without an artifact')
            finish()
            return
          }
        }
      } catch (error) {
        finish(error)
      }
    }
    function finish(error) {
      clearTimeout(timeout)
      tunnel.removeListener('exit', onExit)
      tunnel.removeListener('error', finish)
      tunnel.stdout.removeListener('data', onData)
      // Continue draining, without retaining future event lines. The process
      // remains owned by runtime until cleanup.
      tunnel.stdout.resume()
      if (error) reject(error)
      else resolve(artifact)
    }
    tunnel.once('exit', onExit)
    tunnel.once('error', finish)
    tunnel.stdout.on('data', onData)
  })
}
