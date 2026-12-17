import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

/**
 * A small app on the runner's loopback for `redrop tunnel`: a page that opens
 * a WebSocket and an EventSource back to its own origin, an SSE endpoint that
 * emits slowly (so buffering anywhere on the path shows), and an endpoint that
 * echoes the request headers the tunnel passed on. No dependencies.
 */
export interface TunnelApp {
  port: number
  /** The headers of the most recent request to /headers. */
  headers: () => Record<string, string | string[] | undefined>
  close: () => Promise<void>
}

const page = `<!doctype html><title>tunnel app</title><body><pre id="out"></pre><script>
const out = document.getElementById('out')
const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws')
ws.onopen = () => ws.send('hello through caddy')
ws.onmessage = (e) => { out.dataset.ws = e.data }
ws.onerror = () => { out.dataset.wsError = '1' }
const es = new EventSource('/events')
const times = []
es.onmessage = (e) => {
  times.push(Math.round(performance.now()))
  out.dataset.sse = String(times.length)
  out.dataset.sseTimes = times.join(',')
  if (e.data === 'last') es.close()
}
</script></body>`

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

/** One unfragmented, masked client text frame in, one unmasked text frame back; a close frame ends it. */
function echoFrames(socket: Duplex): void {
  socket.on('data', (buf: Buffer) => {
    const opcode = buf[0]! & 0x0f
    if (opcode === 0x8) return void socket.end(Buffer.from([0x88, 0x00]))
    let len = buf[1]! & 0x7f
    let offset = 2
    if (len === 126) {
      len = buf.readUInt16BE(2)
      offset = 4
    }
    const mask = buf.subarray(offset, offset + 4)
    const payload = Buffer.from(buf.subarray(offset + 4, offset + 4 + len).map((b, i) => b ^ mask[i % 4]!))
    const reply = Buffer.from(`echo:${payload.toString('utf8')}`)
    socket.write(Buffer.concat([Buffer.from([0x81, reply.length]), reply]))
  })
}

export async function startTunnelApp(): Promise<TunnelApp> {
  let lastHeaders: Record<string, string | string[] | undefined> = {}
  const server = http.createServer((req, res) => {
    if (req.url === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      let n = 0
      const timer = setInterval(() => {
        n++
        res.write(`data: ${n === 4 ? 'last' : n}\n\n`)
        if (n === 4) {
          clearInterval(timer)
          res.end()
        }
      }, 400)
      res.on('close', () => clearInterval(timer))
    } else if (req.url === '/headers') {
      lastHeaders = req.headers
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(req.headers))
    } else {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(page)
    }
  })
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key']
    if (req.url !== '/ws' || typeof key !== 'string') return void socket.destroy()
    const accept = createHash('sha1').update(key + GUID).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    echoFrames(socket)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    headers: () => lastHeaders,
    close: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
  }
}
