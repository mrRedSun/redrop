import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReviewEventRequest } from '../src/contract/events.ts'
import { TransportError, transportFailure } from '../src/responses/transport.ts'
import { tinyReview } from '../src/responses/test-support.ts'
import { createDemoTransport, type DemoStorage } from './demo-transport.ts'

const review = tinyReview()
const signal = new AbortController().signal
const id = (n: number) => `ev${String(n).padStart(20, '0')}`
const verdict = (n: number, value: 'looks-good' | null = 'looks-good'): ReviewEventRequest => ({ v: 1, type: 'verdict.set', id: id(n), stopId: 'docs', verdict: value })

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

const base = { review, guideKey: 'guide-1', random: () => 0.5, sleep: async () => {}, now: () => '2026-12-14T12:00:00.000Z', failureRate: 0, minLatencyMs: 0, maxLatencyMs: 0 }

await test('the demo commits like the server: sequence numbers, server time, replays by id', async () => {
  const storage = mapStorage()
  const first = createDemoTransport({ ...base, storage })
  const one = await first.append({ expectedSeq: 0, event: verdict(1) }, signal)
  assert.deepEqual([one.seq, one.event.at], [1, '2026-12-14T12:00:00.000Z'])
  assert.deepEqual(await first.append({ expectedSeq: 0, event: verdict(1) }, signal), one, 'a retried id returns its acknowledgment')
  await assert.rejects(first.append({ expectedSeq: 1, event: verdict(1, null) }, signal), (error: unknown) => transportFailure(error) === 'refused')
  await assert.rejects(first.append({ expectedSeq: 0, event: verdict(2) }, signal), (error: unknown) => transportFailure(error) === 'stale')
  await first.append({ expectedSeq: 1, event: verdict(2, null) }, signal)
  const second = createDemoTransport({ ...base, storage })
  const loaded = await second.load(signal)
  assert.deepEqual([loaded.lastSeq, loaded.state, loaded.review.verdicts], [2, 'open', []])
  assert.ok(second.persistent())
  second.reset()
  assert.equal((await second.load(signal)).lastSeq, 0)
})

await test('line comments get the quote from the diff, and finishing closes the round', async () => {
  const transport = createDemoTransport({ ...base, storage: mapStorage() })
  const target = { kind: 'line', path: 'greet.go', side: 'new', start: 5, end: 6 } as const
  const added = await transport.append({ expectedSeq: 0, event: { v: 1, type: 'comment.added', id: id(1), commentId: id(9), stopId: 'default-name', target, body: 'Why?' } }, signal)
  assert.deepEqual(added.event.type === 'comment.added' && added.event.quote, { text: '\tif name == "" {\n\t\tname = "world"', truncated: false })
  await assert.rejects(transport.append({ expectedSeq: 1, event: { v: 1, type: 'comment.added', id: id(2), commentId: id(8), stopId: 'default-name', target: { ...target, end: 12 }, body: 'x' } }, signal), TransportError)
  await transport.append({ expectedSeq: 1, event: { v: 1, type: 'review.finished', id: id(3), verdict: 'comment', summary: '' } }, signal)
  await assert.rejects(transport.append({ expectedSeq: 2, event: verdict(4) }, signal), (error: unknown) => transportFailure(error) === 'closed')
  const loaded = await transport.load(signal)
  assert.deepEqual([loaded.state, loaded.review.comments[0]!.quote?.text.startsWith('\tif'), loaded.review.finished?.verdict], ['finished', true, 'comment'])
  assert.equal(transport.history().length, 2)
})

await test('storage that throws or is missing degrades to memory', async () => {
  for (const storage of [throwing, null]) {
    const transport = createDemoTransport({ ...base, storage })
    await transport.append({ expectedSeq: 0, event: verdict(1) }, signal)
    assert.equal((await transport.load(signal)).lastSeq, 1)
    assert.equal(transport.persistent(), false)
  }
})

await test('unreadable stored data is dropped, not trusted', async () => {
  const storage = mapStorage()
  storage.setItem('redrop.review-demo.v2:guide-1', JSON.stringify([{ seq: 1, event: { type: 'stop.viewed', id: 'x' } }]))
  assert.equal((await createDemoTransport({ ...base, storage }).load(signal)).lastSeq, 0)
  storage.setItem('redrop.review-demo.v2:guide-1', '{not json')
  assert.equal((await createDemoTransport({ ...base, storage }).load(signal)).lastSeq, 0)
})

await test('simulated failures reject with a retryable error and record nothing', async () => {
  const storage = mapStorage()
  const transport = createDemoTransport({ ...base, storage, failureRate: 1 })
  await assert.rejects(transport.append({ expectedSeq: 0, event: verdict(1) }, signal), (error: unknown) => transportFailure(error) === 'retry')
  assert.equal(storage.data.size, 0)
})
