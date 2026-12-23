// Test support for web upload unit tests: picked files, a fake upload
// server (DESIGN.md "Uploads") and a fake hash worker.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Duration, Effect, Layer } from 'effect'
import { HttpClient, HttpClientError, HttpClientResponse } from 'effect/http'
import { Reactivity } from 'effect/reactivity'
import { RedropApi } from '@/api/redrop-api'
import type { EngineOptions } from './engine'
import { localHasher, type Hasher } from './hashing'
import { serveHasher, type HashReply, type HashRequest, type HashScope, type HashWorker } from './hash-protocol'
import { plan, type Picked, type Plan } from './selection'

// RedropApi requests are relative to the page, as in the dashboard.
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://redrop.example.com', pathname: '/artifacts' } })

export const file = (name: string, content: string | Uint8Array = '') => new File([content as BlobPart], name)
export const picked = (paths: Record<string, string>, roots?: string[]): Picked => {
  const files = Object.entries(paths).map(([path, content]) => ({ path, file: file(path.split('/').pop()!, content) }))
  return { roots: roots ?? [...new Set(files.map((f) => f.path.split('/')[0]))], files, skippedDirs: [] }
}
export const ok = (p: Picked): Plan => {
  const r = plan(p)
  if (!r.ok) assert.fail(r.error)
  return r.plan
}
export const bytesOf = async (stream: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(stream).arrayBuffer())

export const bigText = 'chunked upload body '.repeat(50) // 1000 bytes
export const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

/** Pseudo-random bytes: they do not compress, so a bundle of them spans several chunks. */
export const noiseOf = (n: number, seed = 7) => new Uint8Array(n).map(() => (seed = (seed * 1103515245 + 12345) % 2 ** 31) >> 16)

export const artifactWire = (over: Record<string, unknown> = {}) => ({
  id: 'a1', title: 't', kind: 'bundle', status: 'active', url: 'https://x.usercontent.example/', has_password: false,
  max_views: 0, views: 0, previews: 0, files: 1, size: 1, total_size: 1, version: 2, versions: 2,
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', expires_at: null, last_viewed_at: null, purge_at: null,
  info_button: true, viewer_old_versions: false, feedback: false, browse_files: false, revoked_by_admin: false, e2e: false, online: false, ...over,
})
export const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
export const problem = (status: number, title: string, detail = title) => json({ title, detail }, status)

type Fault = 'offline' | 'lose-response' | 'drop-chunk' | Response
export interface FakeServer {
  readonly bytes: () => Uint8Array
  readonly log: string[]
  /** Bodies of POST /uploads. */
  readonly created: unknown[]
  readonly layer: Layer.Layer<RedropApi>
}

/** The server side of DESIGN.md "Uploads", with injected faults keyed by request number of PUTs (1-based). */
export function fakeServer(chunkSize: number, faults: Record<number, Fault> = {}, onPublish: (body: unknown, n: number) => Response = () => json(artifactWire(), 201)): FakeServer {
  let stored = new Uint8Array(0)
  let size = 0
  let puts = 0
  let publishes = 0
  const log: string[] = []
  const created: unknown[] = []
  const upload = () => ({ id: 'up1', size, received: stored.length, chunk_size: chunkSize, expires_at: '2026-12-01T01:00:00Z' })
  const client = HttpClient.make((req, url) => Effect.gen(function* () {
    const path = url.pathname + url.search
    log.push(`${req.method} ${path}`)
    const body = req.body._tag === 'Uint8Array' ? new TextDecoder().decode(req.body.body) : undefined
    const offline = () => Effect.fail(new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request: req, description: 'offline' }) }))
    let res: Response
    if (req.method === 'POST' && url.pathname === '/api/v1/uploads') {
      created.push(JSON.parse(body!))
      size = JSON.parse(body!).size
      res = json(upload(), 201)
    } else if (req.method === 'GET' && url.pathname === '/api/v1/uploads/up1') {
      res = json(upload())
    } else if (req.method === 'PUT') {
      const n = ++puts
      const chunk = new Uint8Array(yield* Effect.promise(() => (req.body as unknown as { body: Blob }).body.arrayBuffer()))
      const offset = Number(url.searchParams.get('offset'))
      const fault = faults[n]
      if (fault === 'offline') return yield* offline()
      if (fault instanceof Response) return HttpClientResponse.fromWeb(req, fault)
      if (offset !== stored.length) return HttpClientResponse.fromWeb(req, problem(409, 'Conflict', `offset mismatch: server has ${stored.length} bytes`))
      if (fault !== 'drop-chunk') {
        const next = new Uint8Array(stored.length + chunk.length)
        next.set(stored)
        next.set(chunk, stored.length)
        stored = next
      }
      if (fault === 'lose-response') return yield* offline()
      res = json(upload())
    } else {
      res = onPublish(JSON.parse(body ?? 'null'), ++publishes)
    }
    return HttpClientResponse.fromWeb(req, res)
  }))
  const layer = RedropApi.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client)), Layer.provide(Reactivity.layer))
  return { bytes: () => stored, log, created, layer }
}

export const fast: EngineOptions = { retryDelay: () => Duration.zero, maxFailures: 5, busyDelay: Duration.millis(1), busyMaxDelay: Duration.millis(2), busyWait: Duration.seconds(5) }
export const signal = new AbortController().signal
export const noReport = () => undefined
export const run = <A, E>(server: FakeServer, effect: Effect.Effect<A, E, RedropApi>) => Effect.runPromiseExit(effect.pipe(Effect.provide(server.layer)))

/**
 * The page and worker ends of a hash worker, in one thread: every message
 * is structured-cloned (as postMessage does, so anything uncloneable
 * throws) and delivered on a later task, and termination stops delivery.
 */
export function fakeWorker(hasher: Hasher = localHasher()) {
  let t = 0
  let terminated = false
  const replies: HashReply[] = []
  const later = (deliver: () => void) => setTimeout(() => terminated || deliver())
  const page: HashWorker = {
    onmessage: null, onerror: null, onmessageerror: null,
    postMessage: (request) => {
      const data = structuredClone(request)
      later(() => scope.onmessage?.(new MessageEvent<HashRequest>('message', { data })))
    },
    terminate: () => { terminated = true },
  }
  const scope: HashScope = {
    onmessage: null,
    postMessage: (reply) => {
      replies.push(reply)
      const data = structuredClone(reply)
      later(() => page.onmessage?.(new MessageEvent<HashReply>('message', { data })))
    },
  }
  serveHasher(scope, hasher, () => (t += 60)) // every other read count passes the 100 ms throttle
  return { page, replies, terminated: () => terminated }
}
