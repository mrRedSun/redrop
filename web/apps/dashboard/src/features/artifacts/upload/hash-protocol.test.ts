import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Exit } from 'effect'
import { prepareContent } from './content'
import { send } from './engine'
import { localHasher } from './hashing'
import { fromWire, throttled, toWire, workerHasher } from './hash-protocol'
import { SourceChangedError } from './tar'
import { bigText, fakeServer, fakeWorker, fast, file, noReport, noiseOf, ok, picked, run, sha, signal } from './test-support'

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
