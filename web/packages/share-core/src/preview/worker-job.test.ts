import assert from 'node:assert/strict'
import { test } from 'node:test'
import { highlight } from '../code/highlight-client'
import { manualTimers, ScriptedWorker, answeringWorker } from '../code/test-support'
import { runWorkerJob, type JobMessage } from './worker-job.ts'

const decode = (message: unknown): JobMessage<string> => {
  const m = message as { type?: string; value?: string }
  if (m?.type === 'ready') return { kind: 'ready' }
  if (m?.type === 'done' && typeof m.value === 'string') return { kind: 'done', value: m.value }
  return { kind: 'invalid' }
}

function job(worker: ScriptedWorker, timers = manualTimers(), signal?: AbortSignal) {
  const result = runWorkerJob({ create: () => worker, request: { id: 1 }, decode, startMs: 5000, deadlineMs: 200, timers, signal })
  return { result, timers }
}

await test('a job answers after ready and always terminates its worker', async () => {
  const worker = new ScriptedWorker()
  const { result, timers } = job(worker)
  assert.deepEqual(worker.posted, [{ id: 1 }])
  worker.reply({ type: 'ready' })
  worker.reply({ type: 'done', value: 'ok' })
  assert.deepEqual(await result, { ok: true, value: 'ok' })
  assert.equal(worker.terminated, 1)
  assert.equal(timers.pending(), 0, 'no timer outlives the job')
})

await test('the deadline starts at ready, not while the worker loads', async () => {
  const worker = new ScriptedWorker()
  const { result, timers } = job(worker)
  timers.advance(4000) // loading a grammar does not count against the 200 ms
  worker.reply({ type: 'ready' })
  timers.advance(199)
  assert.equal(worker.terminated, 0)
  timers.advance(1)
  assert.deepEqual(await result, { ok: false, reason: 'deadline' })
  assert.equal(worker.terminated, 1, 'a runaway job is terminated')
  worker.reply({ type: 'done', value: 'late' }) // ignored after termination
})

await test('a worker that never becomes ready is stopped at the start budget', async () => {
  const worker = new ScriptedWorker()
  const { result, timers } = job(worker)
  timers.advance(5000)
  assert.deepEqual(await result, { ok: false, reason: 'start-timeout' })
  assert.equal(worker.terminated, 1)
})

await test('crashes, invalid replies, refusals and cancellation fail closed', async () => {
  const crashed = new ScriptedWorker()
  const crash = job(crashed)
  crashed.crash()
  assert.deepEqual(await crash.result, { ok: false, reason: 'crashed' })

  const invalid = new ScriptedWorker()
  const bad = job(invalid)
  invalid.reply({ type: 'ready' })
  invalid.reply({ type: 'ready' })
  assert.deepEqual(await bad.result, { ok: false, reason: 'invalid-reply' })

  const refused = await runWorkerJob({ create: () => { throw new Error('CSP') }, request: {}, decode, startMs: 1, deadlineMs: 1, timers: manualTimers() })
  assert.deepEqual(refused, { ok: false, reason: 'start-failed' })

  const controller = new AbortController()
  const cancelled = new ScriptedWorker()
  const pending = job(cancelled, manualTimers(), controller.signal)
  controller.abort()
  assert.deepEqual(await pending.result, { ok: false, reason: 'cancelled' })
  assert.equal(cancelled.terminated, 1)
  for (const worker of [crashed, invalid]) assert.equal(worker.terminated, 1)
})

await test('the highlight client keeps plain source for plain text, oversized input and worker errors', async () => {
  const timers = manualTimers()
  const never = { create: () => { throw new Error('unused') }, timers }
  assert.deepEqual(await highlight('text', 'plaintext', never), { ok: false, reason: 'plain-text' })
  assert.deepEqual(await highlight('x'.repeat(16385), 'go', never), { ok: false, reason: 'line-too-large' })
  const good = answeringWorker(request => [{ type: 'ready', id: request.id }, { type: 'result', id: request.id, spans: [{ role: 'keyword', text: 'package' }, { role: 'plain', text: ' main' }] }])
  assert.deepEqual(await highlight('package main', 'go', { create: good.create, timers }), { ok: true, spans: [{ role: 'keyword', text: 'package' }, { role: 'plain', text: ' main' }] })
  // Spans that do not spell the source are rejected, never rendered.
  const lying = answeringWorker(request => [{ type: 'ready', id: request.id }, { type: 'result', id: request.id, spans: [{ role: 'plain', text: '<img src=x>' }] }])
  assert.deepEqual(await highlight('package main', 'go', { create: lying.create, timers }), { ok: false, reason: 'invalid-reply' })
  const failing = answeringWorker(request => [{ type: 'error', id: request.id, reason: 'grammar-unavailable' }])
  assert.deepEqual(await highlight('package main', 'go', { create: failing.create, timers }), { ok: false, reason: 'grammar-unavailable' })
  for (const worker of [...good.workers, ...lying.workers, ...failing.workers]) assert.equal(worker.terminated, 1)
})
