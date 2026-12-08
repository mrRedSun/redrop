// redrop's decrypting service worker (DESIGN.md "Viewing"). The server serves
// it as /__redrop/e2e-sw.js only on an end-to-end encrypted artifact's host
// and only past its gates; the viewer registers it with scope /__redrop/v/,
// so it never controls the viewer page or sees a top-level navigation.
//
// For a request from the frame for /__redrop/v/<N>/<path> it decrypts version
// N's manifest, resolves the path, fetches and decrypts the object, and
// answers with the manifest's type and the ciphertext response's security
// headers, so a decrypted page has a plain artifact's origin, isolation and
// policy.
//
// Security invariants:
// * No cache: every object comes from the server through the gates, so a
//   revoked, expired or used-up link stops at once. Only manifests are kept
//   in memory, per version number (numbers are never reused).
// * The key lives in memory only, and is accepted only from top-level
//   windows of this origin. After the browser stops the worker, it asks the
//   open viewer pages again.
// * Objects up to BUFFER_LIMIT are released only after the whole object
//   authenticated; larger ones stream authenticated segments and end with a
//   network error after the last good one. A damaged or swapped object
//   answers redrop's error page, never its bytes.
// * Nothing is injected into the artifact's bytes or DOM.
import { BUFFER_LIMIT, fileBinding, manifestBinding, openBytes, openStream } from './decrypt.ts'
import { codeOf } from './errors.ts'
import { parseManifest, resolve, type Manifest, type ManifestFile } from './manifest.ts'
import { imagePage, problemPage } from './worker-pages.ts'

const KEY_MESSAGE = 'redrop-e2e-key'
const NEED_KEY_MESSAGE = 'redrop-e2e-need-key'
const VERSION_PATH = /^\/__redrop\/v\/([1-9][0-9]*)\/(.*)$/
const KEY_WAIT_MS = 10000

// Headers of the ciphertext response that every decrypted response keeps.
const KEEP = ['content-security-policy', 'referrer-policy', 'x-content-type-options', 'permissions-policy',
  'cross-origin-resource-policy', 'x-robots-tag', 'cache-control', 'strict-transport-security']

export interface ClientLike {
  readonly id?: string
  readonly type: string
  readonly frameType: string
  readonly url?: string
  postMessage?(message: unknown): void
}

interface Waitable {
  waitUntil(p: Promise<unknown>): void
}

export interface MessageLike {
  readonly data: unknown
  readonly source: ClientLike | null
}

export interface FetchLike {
  readonly request: Request
  readonly clientId: string
  respondWith(response: Promise<Response>): void
}

// The worker's global scope, as far as the worker reads it. In a browser
// this is self.
export interface WorkerScope {
  readonly location: { readonly origin: string }
  addEventListener(type: 'install' | 'activate', fn: (event: Waitable) => void): void
  addEventListener(type: 'message', fn: (event: MessageLike) => void): void
  addEventListener(type: 'fetch', fn: (event: FetchLike) => void): void
  skipWaiting(): Promise<void>
  readonly clients: {
    claim(): Promise<void>
    matchAll(options: { type: 'window'; includeUncontrolled: true }): Promise<readonly ClientLike[]>
    get(id: string): Promise<ClientLike | undefined>
  }
  fetch(input: string | Request, init?: RequestInit): Promise<Response>
  setTimeout(fn: () => void, ms: number): number
  clearTimeout(id: number): void
}

interface Session {
  key: CryptoKey
  artifact: string
}

// HttpProblem is a failure the frame is told about in words.
class HttpProblem extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function httpProblem(status: number): HttpProblem {
  if (status === 403) return new HttpProblem(403, 'Your access to this link has ended. Reload the page to open it again.')
  if (status === 429) return new HttpProblem(429, 'Too many requests. Wait a minute and reload the page.')
  return new HttpProblem(404, "This link doesn't exist, or it has expired.")
}

const objectURL = (n: number, name: string) => '/__redrop/v/' + n + '/' + name

const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/')

// inline reports whether a file artifact's frame shows the file; anything
// else downloads.
function inline(type: string): boolean {
  return /^(image|audio|video|text)\//.test(type) || /^application\/(pdf|json|xml)/.test(type)
}

function headersFor(res: Response, m: Manifest, f: ManifestFile, url: URL): Headers {
  const h = new Headers()
  for (const name of KEEP) {
    const value = res.headers.get(name)
    if (value !== null) h.set(name, value)
  }
  let type = f.type
  let attach = url.searchParams.has('download')
  if (m.kind === 'file') {
    // A file artifact's page shows text as text, as the plain file page does.
    if (/^(text\/|application\/(json|xml))/.test(type)) type = 'text/plain; charset=utf-8'
    attach = attach || !inline(type)
  }
  h.set('Content-Type', type)
  const name = f.path.slice(f.path.lastIndexOf('/') + 1)
  h.set('Content-Disposition', (attach ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encodeURIComponent(name))
  return h
}

export function installWorker(scope: WorkerScope): void {
  let session: Session | null = null
  let waiting: Array<(s: Session) => void> = []
  const manifests = new Map<number, Promise<Manifest>>()

  scope.addEventListener('install', e => e.waitUntil(scope.skipWaiting()))
  scope.addEventListener('activate', e => e.waitUntil(scope.clients.claim()))

  scope.addEventListener('message', e => {
    const data = e.data as { type?: unknown; key?: unknown; artifact?: unknown } | null
    const from = e.source
    // Only a top-level window of this origin: never the artifact's frame.
    if (!data || data.type !== KEY_MESSAGE || !from || from.type !== 'window' || from.frameType !== 'top-level') return
    if (typeof data.artifact !== 'string' || !(data.key instanceof CryptoKey)) return
    session = { key: data.key, artifact: data.artifact }
    manifests.clear()
    const ready = waiting
    waiting = []
    for (const resume of ready) resume(session)
  })

  // key returns the session, asking the open viewer pages for the key when
  // this worker was started without one.
  const key = (): Promise<Session> => {
    if (session) return Promise.resolve(session)
    return new Promise((resolveKey, reject) => {
      const done = (s: Session) => {
        scope.clearTimeout(timer)
        resolveKey(s)
      }
      const timer = scope.setTimeout(() => {
        waiting = waiting.filter(w => w !== done)
        reject(new HttpProblem(503, 'This page needs its viewer. Open the link again.'))
      }, KEY_WAIT_MS)
      waiting.push(done)
      scope.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
        for (const c of list) {
          if (c.frameType === 'top-level') c.postMessage?.({ type: NEED_KEY_MESSAGE })
        }
      }, () => {})
    })
  }

  const fetchObject = async (n: number, name: string): Promise<Response> => {
    const res = await scope.fetch(objectURL(n, name), { credentials: 'same-origin', cache: 'no-store', redirect: 'error' })
    if (!res.ok) throw httpProblem(res.status)
    return res
  }

  const manifest = (s: Session, n: number): Promise<Manifest> => {
    let p = manifests.get(n)
    if (!p) {
      const loading = (async () => {
        const res = await fetchObject(n, 'manifest')
        const bytes = new Uint8Array(await res.arrayBuffer())
        return parseManifest(await openBytes(bytes, s.key, manifestBinding(s.artifact, n)))
      })()
      // A failed manifest is not kept, so the next request tries again.
      loading.catch(() => {
        if (manifests.get(n) === loading) manifests.delete(n)
      })
      manifests.set(n, loading)
      p = loading
    }
    return p
  }

  const answer = async (req: Request, url: URL, n: number, rel: string): Promise<Response> => {
    const s = await key()
    const m = await manifest(s, n)
    let path: string
    try {
      path = decodeURIComponent(rel)
    } catch {
      throw new HttpProblem(404, 'Not found')
    }
    const r = resolve(m, path)
    if (r.redirect) return Response.redirect(new URL(objectURL(n, encodePath(r.redirect)) + url.search, url).href, 301)
    if (!r.file) {
      throw new HttpProblem(404, r.listing
        ? 'This folder has no start page. File listings are not available for end-to-end encrypted links.'
        : 'Not found')
    }
    const f = r.file
    if (m.kind === 'file' && /^image\//.test(f.type) && req.mode === 'navigate' && !url.searchParams.has('download')) {
      return imagePage(f.path, url)
    }
    const res = await fetchObject(n, f.object)
    const headers = headersFor(res, m, f, url)
    const binding = fileBinding(s.artifact, n, f.path)
    const head = req.method === 'HEAD'
    if (f.size <= BUFFER_LIMIT) {
      // Small enough to check completely before releasing a byte.
      const plain = await openBytes(new Uint8Array(await res.arrayBuffer()), s.key, binding)
      headers.set('Content-Length', String(plain.length))
      return new Response(head ? null : plain, { status: 200, headers })
    }
    headers.set('Content-Length', String(f.size))
    return new Response(head ? null : openStream(res.body!, s.key, binding), { status: 200, headers })
  }

  const serve = async (req: Request, url: URL, n: number, rel: string): Promise<Response> => {
    try {
      return await answer(req, url, n, rel)
    } catch (err) {
      if (err instanceof HttpProblem) return problemPage(err.status, err.message)
      const code = codeOf(err)
      if (code === 'auth' || code === 'format' || code === 'manifest') {
        return problemPage(502, 'This content failed its integrity check: it was changed, or the link is incomplete. Nothing of it is shown.')
      }
      return problemPage(500, 'This content could not be opened. Reload the page to try again.')
    }
  }

  scope.addEventListener('fetch', e => {
    const req = e.request
    const url = new URL(req.url)
    if (url.origin !== scope.location.origin || (req.method !== 'GET' && req.method !== 'HEAD')) return
    // Top-level pages always go to the server: gates, views, the viewer.
    if (req.mode === 'navigate' && req.destination === 'document') return
    const v = VERSION_PATH.exec(url.pathname)
    if (v) {
      e.respondWith(serve(req, url, Number(v[1]), v[2]!))
      return
    }
    if (url.pathname.startsWith('/__redrop/') || !e.clientId) return
    // A root-absolute subresource (/app.css) of a page inside version N
    // resolves in version N; anything else goes to the network.
    e.respondWith(scope.clients.get(e.clientId).then(c => {
      const cv = c && c.url ? VERSION_PATH.exec(new URL(c.url).pathname) : null
      return cv ? serve(req, url, Number(cv[1]), url.pathname.slice(1)) : scope.fetch(req)
    }))
  })
}
