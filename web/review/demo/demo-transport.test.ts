import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReviewEvent } from '../contract/events.ts'
import { TransportError } from '../responses/transport.ts'
import { createDemoTransport, type DemoStorage } from './demo-transport.ts'

const event = (id: string): ReviewEvent => ({ v: 1, type: 'stop.viewed', id, at: '2026-12-14T09:00:00Z', stopId: 'readme' })

function mapStorage(): DemoStorage & { readonly data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: key => void data.delete(key),
  }
}

const throwing: DemoStorage = {
  getItem: () => { throw new Error('SecurityError') },
  setItem: () => { throw new Error('QuotaExceededError') },
  removeItem: () => { throw new Error('SecurityError') },
}

const base = { guideKey: 'guide-1', random: () => 0.5, sleep: async () => {}, failureRate: 0, minLatencyMs: 0, maxLatencyMs: 0 }

await test('events persist in storage, survive a new transport, and are idempotent by id', async () => {
  const storage = mapStorage()
  const first = createDemoTransport({ ...base, storage })
  await first.append(event('event-001'))
  await first.append(event('event-001'))
  await first.append(event('event-002'))
  const second = createDemoTransport({ ...base, storage })
  assert.deepEqual((await second.load(new AbortController().signal)).map(item => item.id), ['event-001', 'event-002'])
  assert.ok(second.persistent())
  second.reset()
  assert.deepEqual(await second.load(new AbortController().signal), [])
})

await test('storage that throws or is missing degrades to memory', async () => {
  for (const storage of [throwing, null]) {
    const transport = createDemoTransport({ ...base, storage })
    await transport.append(event('event-001'))
    assert.deepEqual((await transport.load(new AbortController().signal)).map(item => item.id), ['event-001'])
    assert.equal(transport.persistent(), false)
  }
})

await test('unreadable stored data is dropped, not trusted', async () => {
  const storage = mapStorage()
  storage.setItem('redrop.review-demo.v1:guide-1', JSON.stringify([{ type: 'stop.viewed', id: 'x' }]))
  assert.deepEqual(await createDemoTransport({ ...base, storage }).load(new AbortController().signal), [])
  storage.setItem('redrop.review-demo.v1:guide-1', '{not json')
  assert.deepEqual(await createDemoTransport({ ...base, storage }).load(new AbortController().signal), [])
})

await test('simulated failures reject with a retryable error and record nothing', async () => {
  const storage = mapStorage()
  const transport = createDemoTransport({ ...base, storage, failureRate: 1 })
  await assert.rejects(transport.append(event('event-001')), TransportError)
  assert.equal(storage.data.size, 0)
})
