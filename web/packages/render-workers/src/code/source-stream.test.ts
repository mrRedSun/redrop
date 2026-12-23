import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadSource, type SourceRequest } from './source-stream'
import { manualTimers, streamedResponse } from './test-support'

const ETAG = `"${'a'.repeat(64)}"`
const request = (size: number, extra: Partial<SourceRequest> = {}): SourceRequest => ({
  url: '/__redrop/source/src/main.go?redrop-version=3', etag: ETAG, size, ...extra,
})
const bytes = (text: string) => new TextEncoder().encode(text).byteLength

function fetching(response: () => Response) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return response()
  }) as unknown as typeof globalThis.fetch
  return { fetch, calls }
}

await test('a complete file streams with its snapshot precondition and split code points', async () => {
  const text = 'a€😀\r\nb'
  const encoded = new TextEncoder().encode(text)
  // Split inside the euro sign, the emoji and the CRLF.
  const chunks = [encoded.slice(0, 2), encoded.slice(2, 5), encoded.slice(5, 8), encoded.slice(8, 9), encoded.slice(9)]
  const { fetch, calls } = fetching(() => streamedResponse(chunks))
  const result = await loadSource(request(encoded.byteLength), { fetch, timers: manualTimers() })
  assert.deepEqual(result, { kind: 'complete', text })
  assert.equal(calls[0]!.url, '/__redrop/source/src/main.go?redrop-version=3')
  assert.deepEqual(calls[0]!.init.headers, { 'If-Match': ETAG })
  assert.equal(calls[0]!.init.credentials, 'same-origin')
  assert.equal(calls[0]!.init.redirect, 'error')
})

await test('fewer bytes than stored is a capped prefix, never a complete file', async () => {
  const { fetch } = fetching(() => streamedResponse(['abc\n']))
  assert.deepEqual(await loadSource(request(10), { fetch, timers: manualTimers() }), { kind: 'capped', text: 'abc\n' })
})

await test('client caps stop reading at the byte and line limits', async () => {
  const { fetch } = fetching(() => streamedResponse(['1\n2\n', '3\n4\n', '5\n']))
  assert.deepEqual(await loadSource(request(10, { maxLines: 3 }), { fetch, timers: manualTimers() }), { kind: 'capped', text: '1\n2\n3\n' })
  const big = fetching(() => streamedResponse(['x'.repeat(10), 'y'.repeat(10)]))
  assert.deepEqual(await loadSource(request(20, { maxBytes: 15 }), { fetch: big.fetch, timers: manualTimers() }), { kind: 'capped', text: 'x'.repeat(10) })
})

await test('a CRLF split across chunks is one line ending for the line cap', async () => {
  const { fetch } = fetching(() => streamedResponse(['a\r', '\nb\r', '\nc']))
  assert.deepEqual(await loadSource(request(bytes('a\r\nb\r\nc'), { maxLines: 3 }), { fetch, timers: manualTimers() }), { kind: 'complete', text: 'a\r\nb\r\nc' })
})

await test('binary, invalid UTF-8, stale snapshots and refusals are explicit states', async () => {
  const cases: [Response, string][] = [
    [streamedResponse([new Uint8Array([0x61, 0xff, 0x62])]), 'binary'],
    [streamedResponse(['a\0b']), 'binary'],
    [streamedResponse([new Uint8Array([0x61, 0xe2, 0x82])]), 'binary'], // truncated code point at the end
    [new Response('changed', { status: 412 }), 'changed'],
    [new Response('not text', { status: 415 }), 'binary'],
    [new Response('missing', { status: 404 }), 'unavailable'],
    [new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }), 'unavailable'],
  ]
  for (const [response, kind] of cases) {
    const { fetch } = fetching(() => response)
    assert.equal((await loadSource(request(3), { fetch, timers: manualTimers() })).kind, kind)
  }
  const { fetch, calls } = fetching(() => streamedResponse(['x']))
  for (const bad of [request(1, { url: 'https://evil.example/x' }), request(1, { url: '/__redrop/source/x' }), request(1, { etag: 'W/"x"' }), request(-1)]) {
    assert.deepEqual(await loadSource(bad, { fetch, timers: manualTimers() }), { kind: 'unavailable' })
  }
  assert.equal(calls.length, 0, 'an invalid request is never sent')
})

await test('timeouts and navigation cancel the request', async () => {
  const pending = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
  })) as unknown as typeof fetch
  const timers = manualTimers()
  const slow = loadSource(request(1), { fetch: pending, timers })
  timers.advance(30_000)
  assert.deepEqual(await slow, { kind: 'timeout' })
  const controller = new AbortController()
  const cancelled = loadSource(request(1), { fetch: pending, timers: manualTimers(), signal: controller.signal })
  controller.abort()
  assert.deepEqual(await cancelled, { kind: 'cancelled' })
  const offline = (async () => { throw new TypeError('network') }) as unknown as typeof fetch
  assert.deepEqual(await loadSource(request(1), { fetch: offline, timers: manualTimers() }), { kind: 'offline' })
})
