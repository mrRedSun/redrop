import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeErrorMessage, encodeFeedback } from './feedback.ts'
import { decodeEndEvent, decodeVersionEvent } from './live.ts'

const version = { version: 2, published: '2026-01-02T03:04:05Z', size: '3 KB', files: 1 }

await test('version events decode with every field checked and a size bound', () => {
  assert.deepEqual(decodeVersionEvent(JSON.stringify(version)), version)
  assert.deepEqual(decodeVersionEvent(JSON.stringify({ ...version, extra: 'ignored' })), version, 'unknown fields are dropped')
  const bad: unknown[] = [
    undefined, 42, '', 'not json', 'null', '[]', '{}',
    JSON.stringify({ ...version, version: 0 }), JSON.stringify({ ...version, version: 1.5 }),
    JSON.stringify({ ...version, version: '2' }), JSON.stringify({ ...version, published: 'today' }),
    JSON.stringify({ ...version, size: 3 }), JSON.stringify({ ...version, size: 'x'.repeat(33) }),
    JSON.stringify({ ...version, files: -1 }), '{"version":2,"published":"2026-01-02T03:04:05Z","size":"3 KB","files":1e400}',
    JSON.stringify({ ...version, note: 'x'.repeat(1100) }),
  ]
  for (const data of bad) assert.equal(decodeVersionEvent(data), null, String(data).slice(0, 60))
})

await test('only an explicit reconnect: true permits a reconnect', () => {
  assert.deepEqual(decodeEndEvent('{"reconnect":true}'), { reconnect: true })
  for (const data of [undefined, '{}', '{"reconnect":"true"}', '{"reconnect":1}', 'true', 'not json', '[true]']) {
    assert.deepEqual(decodeEndEvent(data), { reconnect: false }, String(data))
  }
})

await test('the feedback request lists only its fields', () => {
  const post = { body: 'b', name: 'n', version: 3, page: '/a', quote: null, extra: 'never sent' }
  assert.equal(encodeFeedback(post), '{"body":"b","name":"n","version":3,"page":"/a"}')
  const quote = { exact: 'e', prefix: 'p', suffix: 's', start: 4 }
  assert.deepEqual(JSON.parse(encodeFeedback({ ...post, quote })).quote, { exact: 'e', prefix: 'p', suffix: 's' })
})

await test('error answers decode to a bounded message, null, or not the endpoint\'s JSON', () => {
  assert.equal(decodeErrorMessage('{"error":"x","message":"Wait a minute."}'), 'Wait a minute.')
  assert.equal(decodeErrorMessage(JSON.stringify({ message: 'm'.repeat(400) })), 'm'.repeat(300))
  assert.equal(decodeErrorMessage('{"error":"x"}'), null)
  assert.equal(decodeErrorMessage('{"message":7}'), null)
  assert.equal(decodeErrorMessage('null'), null)
  assert.equal(decodeErrorMessage('<html>proxy error</html>'), undefined)
  assert.equal(decodeErrorMessage(JSON.stringify({ message: 'm'.repeat(5000) })), undefined)
})
