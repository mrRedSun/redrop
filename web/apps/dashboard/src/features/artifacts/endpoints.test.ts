import assert from 'node:assert/strict'
import { test } from 'node:test'
import { harness, response } from '@/api/test-support'
import { commentWire } from './test-support'
import * as artifactEndpoints from './endpoints'

await test('feedback endpoints: list by status, resolve with a body, delete', async () => {
  const h = harness((path) => path.endsWith('/feedback') ? response({ items: [commentWire()] }) : path.endsWith('/c%2F1') && h.requests.at(-1)?.method === 'PATCH' ? response(commentWire({ resolved_at: '2026-11-14T08:00:00Z' })) : response({ ok: true }))
  const list = await h.run(artifactEndpoints.feedback('a 1', 'open'))
  assert.equal(list.length, 1)
  const resolved = await h.run(artifactEndpoints.resolveComment('a1', 'c/1', true))
  assert(resolved.resolved_at instanceof Date)
  await h.run(artifactEndpoints.deleteComment('a1', 'c/1'))
  assert.deepEqual(h.requests.map(({ method, path, body }) => ({ method, path, body })), [
    { method: 'GET', path: '/api/v1/artifacts/a%201/feedback?status=open', body: undefined },
    { method: 'PATCH', path: '/api/v1/artifacts/a1/feedback/c%2F1', body: '{"resolved":true}' },
    { method: 'DELETE', path: '/api/v1/artifacts/a1/feedback/c%2F1', body: undefined },
  ])
  const empty = harness(() => response({ items: null }))
  assert.deepEqual(await empty.run(artifactEndpoints.feedback('a1', 'all')), [])
})
