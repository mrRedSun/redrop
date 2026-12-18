// Web upload: the tar writer (checked against a fixture the Go server
// extracts too), skip rules, selection and entry detection, folder listing,
// and the upload engine's chunking, resume, retry and cancel paths against
// a fake upload server.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { createJiti } from 'jiti'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Duration, Effect, Exit, Fiber, Layer, Schema } from 'effect'
import { HttpClient, HttpClientError, HttpClientResponse } from 'effect/http'
import { Reactivity } from 'effect/reactivity'
import { Conflict } from '@/api/errors'
import { RedropApi } from '@/api/redrop-api'
import { PublishForm, VersionForm, publishDefaults, quotaProblem, toCreateArtifactRequest, toPublishRequest, versionDefaults } from '@/features/artifacts/schemas'
import { prepareContent } from '@/features/artifacts/upload/content'
import { StreamChunks, bundleStream, hashSource, localHasher, type Hasher } from '@/features/artifacts/upload/hashing'
import { fromWire, serveHasher, throttled, toWire, workerHasher, type HashReply, type HashRequest, type HashScope, type HashWorker } from '@/features/artifacts/upload/hash-protocol'
import { finalize, publish, send, type EngineOptions } from '@/features/artifacts/upload/engine'
import { fromEntries, fromFiles, type Entry } from '@/features/artifacts/upload/pick'
import { progressReporter, type UploadProgress } from '@/features/artifacts/upload/progress'
import { plan, type Picked, type Plan } from '@/features/artifacts/upload/selection'
import { skipEntry, skipPath } from '@/features/artifacts/upload/skip-rules'
import { MAX_ENTRY_SIZE, SourceChangedError, fileHeader, paxRecord, splitUstarPath, tarStream } from '@/features/artifacts/upload/tar'

// RedropApi requests are relative to the page, as in the dashboard.
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://redrop.example.com', pathname: '/artifacts' } })

const fixture = new URL('../../internal/sharing/testdata/web-bundle.tar.gz', import.meta.url)
const fixtureManifest = new URL('../../internal/sharing/testdata/web-bundle.json', import.meta.url)

const file = (name: string, content: string | Uint8Array = '') => new File([content as BlobPart], name)
const picked = (paths: Record<string, string>, roots?: string[]): Picked => {
  const files = Object.entries(paths).map(([path, content]) => ({ path, file: file(path.split('/').pop()!, content) }))
  return { roots: roots ?? [...new Set(files.map((f) => f.path.split('/')[0]))], files, skippedDirs: [] }
}
const ok = (p: Picked): Plan => {
  const r = plan(p)
  if (!r.ok) assert.fail(r.error)
  return r.plan
}
const bytesOf = async (stream: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(stream).arrayBuffer())

// ---- tar ----

/** Files of the shared fixture: ustar, a prefix split, PAX for non-ASCII and unsplittable paths, empty and block-sized bodies. */
const fixtureFiles: Array<{ path: string; content: string | Uint8Array }> = [
  { path: 'index.html', content: '<!doctype html><title>Web bundle</title><p>Built by the dashboard tar writer.</p>\n' },
  { path: 'css/site.css', content: 'body { margin: 0 }\n' },
  { path: 'empty.txt', content: '' },
  { path: 'block.bin', content: new Uint8Array(512).map((_, i) => i % 251) },
  { path: `deep/${'d'.repeat(60)}/${'e'.repeat(60)}/page.html`, content: '<p>long path</p>\n' },
  { path: 'naïve/résumé.txt', content: 'non-ASCII path\n' },
  { path: `${'x'.repeat(120)}.txt`, content: 'unsplittable path\n' },
]

await test('tar headers: ustar fields, checksum, prefix split, PAX only when needed', () => {
  const [h] = fileHeader('a.txt', 5)
  const text = (from: number, n: number) => new TextDecoder().decode(h.subarray(from, from + n))
  assert.equal(text(0, 5), 'a.txt')
  assert.equal(text(100, 8), '0000644\0')
  assert.equal(text(124, 12), '00000000005\0')
  assert.equal(text(156, 1), '0')
  assert.equal(text(257, 8), 'ustar\x0000')
  const sum = h.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0)
  assert.equal(parseInt(text(148, 6), 8), sum)

  assert.deepEqual(splitUstarPath('x'.repeat(100)), { prefix: '', name: 'x'.repeat(100) })
  assert.deepEqual(splitUstarPath(`${'p'.repeat(150)}/${'n'.repeat(10)}`), { prefix: 'p'.repeat(150), name: 'n'.repeat(10) })
  assert.equal(splitUstarPath(`${'p'.repeat(156)}/n`), undefined, 'prefix over 155')
  assert.equal(splitUstarPath(`p/${'n'.repeat(101)}`), undefined, 'name over 100')
  assert.equal(splitUstarPath(`ü/${'n'.repeat(100)}`), undefined, 'non-ASCII')
  assert.equal(fileHeader(`${'p'.repeat(150)}/n.txt`, 1).length, 1)
  const pax = fileHeader('naïve.txt', 1)
  assert.equal(pax.length, 4)
  assert.equal(new TextDecoder().decode(pax[0].subarray(156, 157)), 'x')
  assert.throws(() => fileHeader('huge', MAX_ENTRY_SIZE + 1), /too large/)
})

await test('PAX record lengths count their own digits, across digit boundaries', () => {
  for (let n = 0; n < 1100; n++) {
    const record = new TextDecoder().decode(paxRecord('path', 'v'.repeat(n)))
    assert.equal(Number(record.slice(0, record.indexOf(' '))), new TextEncoder().encode(record).length, `value of ${n}`)
  }
})

await test('tar stream fails a file that shrank or grew since it was listed', async () => {
  const shrunk = { path: 'a.txt', file: Object.defineProperty(file('a.txt', 'abc'), 'size', { value: 5 }) as Blob }
  await assert.rejects(bytesOf(tarStream([shrunk])), (e) => e instanceof SourceChangedError && /shrank/.test(e.message))
  const grown = { path: 'b.txt', file: Object.defineProperty(file('b.txt', 'abcdef'), 'size', { value: 2 }) as Blob }
  await assert.rejects(bytesOf(tarStream([grown])), (e) => e instanceof SourceChangedError && /grew/.test(e.message))
})

await test('bundle tar matches the fixture the Go extractor reads (internal/sharing/testdata/web-bundle.tar.gz)', async () => {
  const entries = fixtureFiles.map((f) => ({ path: f.path, file: file(f.path, f.content) }))
  const read: number[] = []
  const tar = await bytesOf(tarStream(entries, (n) => read.push(n)))
  assert.equal(read.reduce((a, b) => a + b, 0), entries.reduce((n, e) => n + e.file.size, 0))
  assert.equal(tar.length % 512, 0)
  const gz = await bytesOf(bundleStream(entries))
  assert.deepEqual(new Uint8Array(gunzipSync(gz)), tar, 'gzip round trip')
  if (process.env.UPDATE_WEB_BUNDLE_FIXTURE === '1') {
    await writeFile(fixture, gz)
    const manifest = fixtureFiles.map((f) => {
      const bytes = typeof f.content === 'string' ? new TextEncoder().encode(f.content) : f.content
      return { path: f.path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    })
    await writeFile(fixtureManifest, JSON.stringify(manifest, null, 2) + '\n')
  }
  assert.deepEqual(new Uint8Array(gunzipSync(await readFile(fixture))), tar, 'the committed fixture is what this writer builds (UPDATE_WEB_BUNDLE_FIXTURE=1 rewrites it)')
})

// ---- skip rules and selection ----

await test('skip rules match the CLI: editor/VCS files counted, secrets warned, examples kept', () => {
  for (const name of ['.DS_Store', 'Thumbs.db', '.git', 'page.html~', '.#lock', '#auto#', '.page.swp', '.page.swa', '.page.swx', 'x___jb_tmp___', '.goutputstream-1']) {
    assert.deepEqual(skipEntry(name, false), { skip: true, counted: true, secret: false }, name)
  }
  for (const name of ['#', '##', '4913', 'x.swp', '.logo.svg', '.schema.sql', '.key.sig', '.env.example', 'id_rsa.pub', 'notes.md']) {
    assert.equal(skipEntry(name, false).skip, false, name)
  }
  for (const name of ['.env', '.env.local', 'ID_RSA', 'server.key', 'cert.p12', '.npmrc', '.docker/config.json', '.kube/config']) {
    assert.deepEqual(skipEntry(name, false), { skip: true, counted: true, secret: true }, name)
  }
  assert.equal(skipEntry('docker/config.json', false).skip, false)
  assert.deepEqual(skipPath('node_modules/x/index.js'), { skip: true, counted: false, secret: false, at: 'node_modules' })
  assert.deepEqual(skipPath('a/.ssh/id'), { skip: true, counted: false, secret: true, at: 'a/.ssh' })
  assert.equal(skipPath('a/NODE_MODULES/b.js').skip, false, 'directory names match exactly')
})

await test('one picked file: html for .html/.htm, file otherwise; secret names warn but publish', () => {
  for (const [name, kind] of [['page.HTML', 'html'], ['p.htm', 'html'], ['data.csv', 'file'], ['notes.md', 'file'], ['site.tar.gz', 'file']] as const) {
    const p = ok(picked({ [name]: 'x' }))
    assert.equal(p.kind, kind, name)
    assert.equal(p.filename, name)
    assert.deepEqual(p.warnings, [])
  }
  const secret = ok(picked({ '.env': 'TOKEN=x' }))
  assert.equal(secret.kind, 'file')
  assert.equal(secret.warnings.length, 1)
})

await test('a folder is a bundle relative to the folder, skipped files dropped, index.html detected', () => {
  const p = ok(picked({
    'site/index.html': '<p>hi</p>', 'site/css/a.css': 'a', 'site/.DS_Store': 'x', 'site/.env': 'secret', 'site/.env.example': 'ok',
    'site/node_modules/m/index.js': 'x', 'site/.git/HEAD': 'x',
  }))
  assert(p.kind === 'bundle')
  assert.equal(p.filename, 'site')
  assert.deepEqual(p.files.map((f) => f.path), ['.env.example', 'css/a.css', 'index.html'])
  assert.equal(p.skipped, 2, '.DS_Store and .env; not files inside skipped folders')
  assert.equal(p.warnings.length, 1)
  assert.match(p.warnings[0], /^\.env: /)
  assert.equal(p.hasIndex, true)
  assert.deepEqual(p.pages, [])
  assert.equal(p.size, 9 + 1 + 2)
})

await test('entry detection: no root index.html offers the HTML files; none is a listing', () => {
  const pages = ok(picked({ 'docs/guide.html': 'g', 'docs/api/index.html': 'i', 'docs/readme.txt': 'r' }))
  assert(pages.kind === 'bundle')
  assert.equal(pages.hasIndex, false)
  assert.deepEqual(pages.pages, ['api/index.html', 'guide.html'])
  const listing = ok(picked({ 'data/a.csv': '1', 'data/b.csv': '2' }))
  assert(listing.kind === 'bundle')
  assert.deepEqual(listing.pages, [])
})

await test('several picked items keep their names; duplicates, empty folders and secret folders are refused', () => {
  const p = ok(picked({ 'a.html': 'a', 'b.css': 'b' }))
  assert(p.kind === 'bundle')
  assert.equal(p.filename, 'files')
  assert.deepEqual(p.files.map((f) => f.path), ['a.html', 'b.css'])
  const two = ok(picked({ 'one/x.txt': '1', 'two/x.txt': '2' }))
  assert(two.kind === 'bundle')
  assert.deepEqual(two.files.map((f) => f.path), ['one/x.txt', 'two/x.txt'])
  assert.deepEqual(plan({ roots: ['x.txt', 'x.txt'], files: [{ path: 'x.txt', file: file('x.txt') }, { path: 'x.txt', file: file('x.txt') }], skippedDirs: [] }), { ok: false, error: 'x.txt was picked twice. Pick one folder, or files with different names.' })
  assert.equal(plan(picked({ 'site/.DS_Store': 'x' })).ok, false)
  assert.equal(plan({ roots: ['site'], files: [], skippedDirs: [] }).ok, false)
  const ssh = plan(picked({ '.ssh/id_ed25519.pub': 'k' }))
  assert(!ssh.ok && /secret folder/.test(ssh.error))
})

await test('picker files keep the chosen folder name from webkitRelativePath', () => {
  const inFolder = Object.defineProperty(file('a.txt', 'a'), 'webkitRelativePath', { value: 'site/a.txt' })
  assert.deepEqual(fromFiles([inFolder]).roots, ['site'])
  assert.deepEqual(fromFiles([file('a.txt'), file('b.txt')]).roots, ['a.txt', 'b.txt'])
})

await test('dropped folders are walked in batches and skipped folders are never entered', async () => {
  let opened = 0
  const f = (name: string): Entry & { file: (ok: (f: File) => void) => void } => ({ name, isFile: true, isDirectory: false, file: (done) => done(file(name, name)) })
  const dir = (name: string, children: Entry[], batch = 2): Entry & { createReader: () => unknown } => ({
    name, isFile: false, isDirectory: true,
    createReader: () => {
      opened++
      let at = 0
      return { readEntries: (done: (e: Entry[]) => void) => { done(children.slice(at, at + batch)); at += batch } }
    },
  })
  const listed = await fromEntries([dir('site', [f('index.html'), f('a.css'), f('b.css'), dir('node_modules', [f('x.js')]), dir('.aws', [f('credentials')]), dir('sub', [f('c.html')])])])
  assert.deepEqual(listed.files.map((x) => x.path), ['site/index.html', 'site/a.css', 'site/b.css', 'site/sub/c.html'])
  assert.deepEqual(listed.skippedDirs, ['site/node_modules', 'site/.aws'])
  assert.equal(opened, 2, 'site and sub only')
  const p = ok(listed)
  assert(p.kind === 'bundle')
  assert.equal(p.warnings.length, 1)
  assert.match(p.warnings[0], /^\.aws: /)
})

// ---- forms ----

await test('publish form maps to the fields redrop share sends; defaults are omitted', () => {
  const content = { uploadId: 'u1', sha256: 'ab', kind: 'bundle' as const, filename: 'site', entry: '' }
  const defaults = Schema.decodeUnknownSync(PublishForm)(publishDefaults)
  assert.deepEqual(toCreateArtifactRequest(content, defaults), { upload_id: 'u1', sha256: 'ab', kind: 'bundle', filename: 'site' })
  const set = Schema.decodeUnknownSync(PublishForm)({ title: ' Report ', ttl: '30d', password: 'example-test-only', maxViews: '1', note: ' first ', entry: 'docs/a.html' })
  assert.deepEqual(toCreateArtifactRequest({ ...content, entry: set.entry }, set), {
    upload_id: 'u1', sha256: 'ab', kind: 'bundle', filename: 'site', entry: 'docs/a.html', note: 'first', title: 'Report', ttl: '30d', password: 'example-test-only', max_views: 1,
  })
  assert.deepEqual(toPublishRequest(content, Schema.decodeUnknownSync(VersionForm)(versionDefaults)), { upload_id: 'u1', sha256: 'ab', kind: 'bundle', filename: 'site' })
  assert.throws(() => Schema.decodeUnknownSync(PublishForm)({ ...publishDefaults, maxViews: '-1' }))
  assert.throws(() => Schema.decodeUnknownSync(VersionForm)({ ...versionDefaults, note: 'x'.repeat(501) }))
})

await test('quota: no quota passes; otherwise the bytes must fit what is left', () => {
  assert.equal(quotaProblem(10 ** 12, { quota_bytes: 0, used_bytes: 5 }), undefined)
  assert.equal(quotaProblem(500, { quota_bytes: 1000, used_bytes: 500 }), undefined)
  assert.match(quotaProblem(501, { quota_bytes: 1000, used_bytes: 500 }) ?? '', /only 500 B of your 1.0 kB quota is left/)
  assert.match(quotaProblem(1, { quota_bytes: 1000, used_bytes: 2000 }) ?? '', /only 0 B/)
})

await test('progress: speed over the stage, throttled within a stage, stage changes and completion always pass', () => {
  let t = 0
  const seen: UploadProgress[] = []
  const report = progressReporter((p) => seen.push(p), () => t, 100)
  report('reading', 0, 1000)
  t = 50; report('reading', 100, 1000)
  t = 1000; report('reading', 500, 1000)
  t = 1010; report('reading', 1000, 1000)
  t = 1020; report('uploading', 0, 2000)
  t = 3020; report('uploading', 1000, 2000)
  assert.deepEqual(seen.map((p) => [p.stage, p.done]), [['reading', 0], ['reading', 500], ['reading', 1000], ['uploading', 0], ['uploading', 1000]])
  assert.equal(seen[1].bytesPerSecond, 500)
  assert.equal(seen[4].bytesPerSecond, 500)
})

// ---- engine against a fake upload server ----

const artifactWire = (over: Record<string, unknown> = {}) => ({
  id: 'a1', title: 't', kind: 'bundle', status: 'active', url: 'https://x.usercontent.example/', has_password: false,
  max_views: 0, views: 0, previews: 0, files: 1, size: 1, total_size: 1, version: 2, versions: 2,
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', expires_at: null, last_viewed_at: null, purge_at: null,
  info_button: true, viewer_old_versions: false, feedback: false, browse_files: false, revoked_by_admin: false, e2e: false, online: false, ...over,
})
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const problem = (status: number, title: string, detail = title) => json({ title, detail }, status)

type Fault = 'offline' | 'lose-response' | 'drop-chunk' | Response
interface FakeServer {
  readonly bytes: () => Uint8Array
  readonly log: string[]
  /** Bodies of POST /uploads. */
  readonly created: unknown[]
  readonly layer: Layer.Layer<RedropApi>
}

/** The server side of DESIGN.md "Uploads", with injected faults keyed by request number of PUTs (1-based). */
function fakeServer(chunkSize: number, faults: Record<number, Fault> = {}, onPublish: (body: unknown, n: number) => Response = () => json(artifactWire(), 201)): FakeServer {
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

const fast: EngineOptions = { retryDelay: () => Duration.zero, maxFailures: 5, busyDelay: Duration.millis(1), busyMaxDelay: Duration.millis(2), busyWait: Duration.seconds(5) }
const signal = new AbortController().signal
const noReport = () => undefined
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const run = <A, E>(server: FakeServer, effect: Effect.Effect<A, E, RedropApi>) => Effect.runPromiseExit(effect.pipe(Effect.provide(server.layer)))

const bigText = 'chunked upload body '.repeat(50) // 1000 bytes

await test('a single file goes up in chunk_size pieces, resuming after a lost response and a network error', async () => {
  const p = ok(picked({ 'notes.txt': bigText }))
  const content = await prepareContent(p, signal, noReport)
  assert.equal(content.sha256, sha(new TextEncoder().encode(bigText)))
  const server = fakeServer(300, { 2: 'lose-response', 3: 'offline' })
  const exit = await run(server, send(content, undefined, noReport, fast))
  assert(Exit.isSuccess(exit), String(exit))
  assert.equal(new TextDecoder().decode(server.bytes()), bigText)
  assert.deepEqual(server.log, [
    'POST /api/v1/uploads',
    'PUT /api/v1/uploads/up1?offset=0',
    'PUT /api/v1/uploads/up1?offset=300', // stored, response lost
    'GET /api/v1/uploads/up1', // server has 600: resume there
    'PUT /api/v1/uploads/up1?offset=600', // network error, nothing stored
    'GET /api/v1/uploads/up1',
    'PUT /api/v1/uploads/up1?offset=600',
    'PUT /api/v1/uploads/up1?offset=900',
  ])
})

await test('a bundle resumes below what was sent by rebuilding its archive, and verifies it hashed the same bytes', async () => {
  // Incompressible bytes, so the archive spans several chunks.
  let seed = 7
  const noise = new Uint8Array(3000).map(() => (seed = (seed * 1103515245 + 12345) % 2 ** 31) >> 16)
  const p = ok({ roots: ['site'], files: [{ path: 'site/index.html', file: file('index.html', bigText) }, { path: 'site/b.bin', file: file('b.bin', noise) }], skippedDirs: [] })
  const content = await prepareContent(p, signal, noReport)
  // Chunk 2 is "acknowledged" but not stored: the next offset conflicts (409) and the status says to go back.
  const server = fakeServer(512, { 2: 'drop-chunk' })
  const exit = await run(server, send(content, 'a1', noReport, fast))
  assert(Exit.isSuccess(exit), String(exit))
  assert.equal(server.bytes().length, content.size)
  assert.equal(sha(server.bytes()), content.sha256)
  const tar = new TextDecoder('latin1').decode(gunzipSync(server.bytes()))
  assert(tar.includes(bigText) && tar.includes('index.html') && !tar.includes('site/'), 'paths are relative to the folder')
  assert(server.log.includes('GET /api/v1/uploads/up1'))
  assert.equal(server.log.filter((l) => l === 'PUT /api/v1/uploads/up1?offset=512').length, 2, 'chunk 2 sent again')
})

await test('stream chunks: sha256() can be read mid-stream and again, and keeps covering what is read next', async () => {
  const bytes = new TextEncoder().encode(bigText)
  const chunks = new StreamChunks(() => new Blob([bytes]).stream())
  assert.equal(chunks.sha256(), '')
  await chunks.read(0, 400)
  const first = chunks.sha256()
  assert.equal(first, sha(bytes.subarray(0, 400)))
  assert.equal(chunks.sha256(), first)
  await chunks.read(400, 600)
  assert.equal(chunks.sha256(), sha(bytes))
  assert.equal(chunks.sha256(), sha(bytes))
  await chunks.close()
})

// ---- hashing and the hash worker protocol ----

/** Pseudo-random bytes: they do not compress, so a bundle of them spans several chunks. */
const noiseOf = (n: number, seed = 7) => new Uint8Array(n).map(() => (seed = (seed * 1103515245 + 12345) % 2 ** 31) >> 16)

/**
 * The page and worker ends of a hash worker, in one thread: every message
 * is structured-cloned (as postMessage does, so anything uncloneable
 * throws) and delivered on a later task, and termination stops delivery.
 */
function fakeWorker(hasher: Hasher = localHasher()) {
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

await test('hashing: a file and a bundle hash to the bytes the upload sends, counting source bytes read', async () => {
  const noise = noiseOf(200_000)
  const reads: number[] = []
  assert.deepEqual(await hashSource({ kind: 'file', file: file('n.bin', noise) }, (n) => reads.push(n)), { sha256: sha(noise), size: noise.length })
  assert.equal(reads.at(-1), noise.length)
  const files = [{ path: 'index.html', file: file('index.html', bigText) }, { path: 'n.bin', file: file('n.bin', noise) }]
  const gz = await bytesOf(bundleStream(files))
  const bundleReads: number[] = []
  assert.deepEqual(await hashSource({ kind: 'bundle', files }, (n) => bundleReads.push(n)), { sha256: sha(gz), size: gz.length })
  assert.equal(bundleReads.at(-1), bigText.length + noise.length)
  const shrunk = { size: 10, stream: () => new Blob(['short']).stream() } as unknown as Blob
  await assert.rejects(hashSource({ kind: 'file', file: shrunk }, noReport), (e) => e instanceof SourceChangedError && /changed while it was read/.test(e.message))
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(hashSource({ kind: 'file', file: file('a', 'abc') }, noReport, aborted.signal), { name: 'AbortError' })
})

await test('hash protocol: read counts are throttled; errors cross the boundary with their type and message', () => {
  let t = 0
  const seen: number[] = []
  const emit = throttled((n) => seen.push(n), 100, () => t)
  for (const [at, n] of [[0, 1], [50, 2], [100, 3], [150, 4], [250, 5]]) { t = at; emit(n) }
  assert.deepEqual(seen, [1, 3, 5])
  const changed = fromWire(structuredClone(toWire(new SourceChangedError('site/a.css', 'grew while it was read'))))
  assert(changed instanceof SourceChangedError)
  assert.equal(changed.path, 'site/a.css')
  assert.equal(changed.message, 'site/a.css grew while it was read. Pick it again and retry.')
  const other = fromWire(toWire(new TypeError('disk gone')))
  assert(!(other instanceof SourceChangedError))
  assert.equal(other.message, 'disk gone')
  assert.match(fromWire(toWire('thrown string')).message, /could not be read/)
})

await test('hash worker: a bundle is hashed, sent in chunks and verified through the worker, resuming below what was sent', async () => {
  const worker = fakeWorker()
  const p = ok({ roots: ['site'], files: [{ path: 'site/index.html', file: file('index.html', bigText) }, { path: 'site/b.bin', file: file('b.bin', noiseOf(3000)) }], skippedDirs: [] })
  const reads: number[] = []
  const content = await prepareContent(p, signal, (n) => reads.push(n), workerHasher(worker.page))
  assert(reads.length > 0 && reads.length < worker.replies.length, 'throttled read counts reach the page')
  const server = fakeServer(512, { 2: 'drop-chunk' })
  const exit = await run(server, send(content, undefined, noReport, fast))
  assert(Exit.isSuccess(exit), String(exit))
  assert.equal(sha(server.bytes()), content.sha256)
  assert.equal(server.bytes().length, content.size)
  assert(worker.replies.some((r) => r.type === 'result' && r.result instanceof Blob), 'chunks come back as Blobs')
  assert.equal(worker.terminated(), false, 'the worker stays up to build the chunks')
  await content.close()
  assert.equal(worker.terminated(), true)
})

await test('hash worker: a single file is hashed in the worker, which then stops; chunks are slices of the File', async () => {
  const worker = fakeWorker()
  const content = await prepareContent(ok(picked({ 'a.txt': bigText })), signal, noReport, workerHasher(worker.page))
  assert.equal(content.sha256, sha(new TextEncoder().encode(bigText)))
  assert.equal(worker.terminated(), true)
  assert.equal(await (await content.chunk(10, 5)).text(), bigText.slice(10, 15))
})

await test('hash worker: a changed file, a worker that cannot start and an abort all fail the read and stop the worker', async () => {
  const shrinks = fakeWorker({ ...localHasher(), hash: () => Promise.reject(new SourceChangedError('a.txt', 'shrank while it was read')) })
  const changed = prepareContent(ok(picked({ 'site/a.txt': 'a', 'site/b.txt': 'b' })), signal, noReport, workerHasher(shrinks.page))
  await assert.rejects(changed, (e) => e instanceof SourceChangedError && e.message === 'a.txt shrank while it was read. Pick it again and retry.')
  assert.equal(shrinks.terminated(), true)

  // postMessage refuses what it cannot clone (a File always clones; this stand-in does not).
  const uncloneable = fakeWorker()
  const fake = { size: 3, stream: () => new Blob(['abc']).stream() } as unknown as Blob
  await assert.rejects(workerHasher(uncloneable.page).hash({ kind: 'file', file: fake }, noReport, signal), /could not pass the files/)
  assert.equal(uncloneable.terminated(), true)

  const broken = fakeWorker()
  const hasher = workerHasher(broken.page)
  const starting = hasher.hash({ kind: 'file', file: file('a', 'abc') }, noReport, signal)
  broken.page.onerror?.(new Event('error') as ErrorEvent)
  await assert.rejects(starting, /could not start reading the files/)
  assert.equal(broken.terminated(), true)
  await assert.rejects(hasher.sent(), /could not start reading the files/, 'a dead worker fails every later request')

  // A hash that never finishes: only the abort ends it.
  const stuck = fakeWorker({ ...localHasher(), hash: () => new Promise(() => undefined) })
  const controller = new AbortController()
  const hashing = workerHasher(stuck.page).hash({ kind: 'file', file: file('a', 'abc') }, noReport, controller.signal)
  await new Promise((r) => setTimeout(r, 5))
  controller.abort()
  await assert.rejects(hashing, { name: 'AbortError' })
  assert.equal(stuck.terminated(), true)
})

await test('hash worker: requests run one at a time', async () => {
  const worker = fakeWorker()
  const hasher = workerHasher(worker.page)
  const first = hasher.hash({ kind: 'file', file: file('a', 'abc') }, noReport, signal)
  await assert.rejects(hasher.sent(), /busy/)
  assert.equal((await first).sha256, sha(new TextEncoder().encode('abc')))
  assert.equal(await hasher.sent(), '', 'no bundle hashed: nothing sent')
  await hasher.close()
})

await test('the upload declares the artifact it is a version of, and the e2e refusal stops it before any byte', async () => {
  const content = await prepareContent(ok(picked({ 'a.html': 'x' })), signal, noReport)
  const server = fakeServer(512)
  assert(Exit.isSuccess(await run(server, send(content, 'a1', noReport, fast))))
  assert.deepEqual(server.created, [{ size: content.size, artifact_id: 'a1' }])
  const fresh = fakeServer(512)
  await run(fresh, send(content, undefined, noReport, fast))
  assert.deepEqual(fresh.created, [{ size: content.size }])
  const requests: string[] = []
  const encrypted = RedropApi.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, HttpClient.make((req, url) => {
      requests.push(`${req.method} ${url.pathname}`)
      return Effect.succeed(HttpClientResponse.fromWeb(req, problem(400, 'Bad Request', 'this artifact is end-to-end encrypted; publish new versions with redrop update')))
    }))),
    Layer.provide(Reactivity.layer),
  )
  const exit = await Effect.runPromiseExit(send(content, 'a1', noReport, fast).pipe(Effect.provide(encrypted)))
  assert(Exit.isFailure(exit))
  assert.match(String(exit.cause), /end-to-end encrypted/)
  assert.deepEqual(requests, ['POST /api/v1/uploads'])
})

await test('client errors are not retried; resumable errors give up after five failures in a row', async () => {
  const content = await prepareContent(ok(picked({ 'a.txt': bigText })), signal, noReport)
  const tooLarge = fakeServer(300, { 1: problem(413, 'Request Entity Too Large', 'chunk too large') })
  const exit = await run(tooLarge, send(content, undefined, noReport, fast))
  assert(Exit.isFailure(exit))
  assert.equal(tooLarge.log.filter((l) => l.startsWith('PUT')).length, 1)
  const flaky = fakeServer(300, Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [n, problem(502, 'Bad Gateway')])))
  const gaveUp = await run(flaky, send(content, undefined, noReport, fast))
  assert(Exit.isFailure(gaveUp))
  assert.equal(flaky.log.filter((l) => l.startsWith('PUT')).length, 6)
  const recovers = fakeServer(300, Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, problem(502, 'Bad Gateway')])))
  assert(Exit.isSuccess(await run(recovers, send(content, undefined, noReport, fast))))
})

await test('finalizing waits while another publication of the account is in progress', async () => {
  let calls = 0
  const busy = Effect.suspend(() => ++calls < 3 ? Effect.fail(fakeConflict('publication_in_progress')) : Effect.succeed('published'))
  assert.equal(await Effect.runPromise(finalize(busy, fast)), 'published')
  assert.equal(calls, 3)
  const other = await Effect.runPromiseExit(finalize(Effect.fail(fakeConflict('something_else')), fast))
  assert(Exit.isFailure(other))
})
function fakeConflict(code: string) {
  return new Conflict({ status: 409, code, message: code })
}

await test('publish: reads, uploads and posts the version with the note and start page', async () => {
  const bodies: unknown[] = []
  const server = fakeServer(4096, {}, (body) => (bodies.push(body), json(artifactWire(), 201)))
  const p = ok(picked({ 'docs/a.html': 'a', 'docs/b.html': 'b' }))
  const stages = new Set<string>()
  const { createVersion } = await import('@/features/artifacts/endpoints')
  const exit = await run(server, publish(p, 'b.html', 'a1', (stage) => stages.add(stage), (c) => createVersion('a1', toPublishRequest(c, { note: 'second', entry: 'b.html' })), fast))
  assert(Exit.isSuccess(exit), String(exit))
  assert.deepEqual([...stages], ['reading', 'uploading', 'publishing'])
  assert.deepEqual(bodies, [{ upload_id: 'up1', sha256: sha(server.bytes()), kind: 'bundle', filename: 'docs', entry: 'b.html', note: 'second' }])
  assert.equal(server.log.at(-1), 'POST /api/v1/artifacts/a1/versions')
})

await test('cancelling interrupts the upload: no further chunks are sent', { timeout: 10_000 }, async () => {
  const content = await prepareContent(ok(picked({ 'a.txt': bigText })), signal, noReport)
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  const server = fakeServer(300)
  const slow = Layer.succeed(HttpClient.HttpClient, HttpClient.make((req, url) => Effect.gen(function* () {
    server.log.push(`${req.method} ${url.pathname}${url.search}`)
    if (req.method === 'PUT') yield* Effect.promise(() => held)
    return HttpClientResponse.fromWeb(req, json({ id: 'up1', size: 1000, received: 0, chunk_size: 300, expires_at: '2026-12-01T01:00:00Z' }, 201))
  })))
  const layer = RedropApi.layer.pipe(Layer.provide(slow), Layer.provide(Reactivity.layer))
  const fiber = Effect.runFork(send(content, undefined, noReport, fast).pipe(Effect.provide(layer)))
  while (!server.log.some((l) => l.startsWith('PUT'))) await new Promise((r) => setTimeout(r, 1))
  await Effect.runPromise(Fiber.interrupt(fiber))
  release()
  await new Promise((r) => setTimeout(r, 5))
  assert.deepEqual(server.log, ['POST /api/v1/uploads', 'PUT /api/v1/uploads/up1?offset=0'])
})

// ---- drop zone markup ----

const jsx = createJiti(import.meta.url, { alias: { '@': fileURLToPath(new URL('../apps/dashboard/src', import.meta.url)) }, jsx: { runtime: 'automatic' } })
const { DropZone } = await jsx.import<typeof import('@/features/artifacts/components/upload/drop-zone')>('../apps/dashboard/src/features/artifacts/components/upload/drop-zone.tsx')

await test('drop zone: a labelled group with picker buttons; disabled with its reason for encrypted artifacts; errors described', () => {
  const html = renderToStaticMarkup(createElement(DropZone, { title: 'Drop here', hint: 'Any file', active: false, error: 'Nothing to publish', onFiles: () => undefined }))
  const labelled = /role="group" aria-labelledby="([^"]+)" aria-describedby="([^" ]+) ([^"]+)"/.exec(html)
  assert(labelled, html)
  assert(html.includes(`id="${labelled[1]}"`) && html.includes(`id="${labelled[2]}"`) && html.includes(`id="${labelled[3]}"`))
  assert.match(html, /<button[^>]*type="button"[^>]*>.*Choose files<\/button>/)
  assert.match(html, /Nothing to publish/)
  assert(!/disabled=""/.test(html))
  const off = renderToStaticMarkup(createElement(DropZone, { title: 'Drop here', hint: 'Any file', active: false, disabled: true, disabledReason: 'Use redrop update', onFiles: () => undefined }))
  assert.match(off, /Use redrop update/)
  assert(!off.includes('Any file'))
  assert.match(off, /<button[^>]*disabled=""/)
})
