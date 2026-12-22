import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { Effect, Exit, Fiber, Layer } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { Reactivity } from 'effect/reactivity'
import { Conflict } from '@/api/errors'
import { RedropApi } from '@/api/redrop-api'
import { toPublishRequest } from '@/features/artifacts/schemas'
import { prepareContent } from './content'
import { finalize, publish, send } from './engine'
import { artifactWire, bigText, fakeServer, fast, file, json, noReport, ok, picked, problem, run, sha, signal } from './test-support'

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
