import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ReviewSession, unsavedCount } from './session.ts'
import { fixedEnvironment, flush, manualTransport, tinyReview } from './test-support.ts'
import type { ReviewEvent } from '../contract/events.ts'

const review = tinyReview()

async function readySession(initial: readonly ReviewEvent[] = []) {
  const manual = manualTransport(initial)
  const session = new ReviewSession(review, manual.transport, fixedEnvironment())
  await session.start()
  return { session, ...manual }
}

await test('a session loads recorded events and refuses commands until it is ready', async () => {
  const manual = manualTransport()
  const session = new ReviewSession(review, manual.transport, fixedEnvironment())
  assert.deepEqual(session.dispatch({ type: 'view-stop', stopId: 'readme' }), { ok: false, error: 'not-ready' })
  const recorded: ReviewEvent = { v: 1, type: 'stop.viewed', id: 'recorded-1', at: '2026-12-14T09:00:00Z', stopId: 'readme' }
  const loaded = await readySession([recorded])
  const snapshot = loaded.session.getSnapshot()
  assert.deepEqual([snapshot.load.status, snapshot.saved, snapshot.save], ['ready', 1, 'saved'])
  assert.ok(snapshot.state.viewed.has('readme'))
})

await test('events apply at once and are sent one at a time, in order', async () => {
  const { session, pending, recorded } = await readySession()
  let notified = 0
  session.subscribe(() => notified++)
  session.dispatch({ type: 'view-stop', stopId: 'default-name' })
  session.dispatch({ type: 'set-verdict', stopId: 'default-name', verdict: 'looks-good' })
  assert.equal(session.getSnapshot().state.verdicts.get('default-name'), 'looks-good')
  assert.equal(session.getSnapshot().save, 'saving')
  assert.equal(unsavedCount(session.getSnapshot()), 2)
  await flush()
  assert.equal(pending.length, 1, 'only the first event is in flight')
  pending[0]!.resolve()
  await flush()
  assert.equal(pending.length, 2)
  pending[1]!.resolve()
  await flush()
  assert.deepEqual(recorded.map(event => event.type), ['stop.viewed', 'verdict.set'])
  assert.equal(session.getSnapshot().save, 'saved')
  assert.ok(notified >= 4)
})

await test('a failed send stops the outbox until retry, and later events keep their place', async () => {
  const { session, pending, recorded } = await readySession()
  session.dispatch({ type: 'view-stop', stopId: 'default-name' })
  await flush()
  pending[0]!.reject('Offline')
  await flush()
  assert.deepEqual([session.getSnapshot().save, session.getSnapshot().saveError], ['failed', 'Offline'])
  session.dispatch({ type: 'view-stop', stopId: 'readme' })
  await flush()
  assert.equal(pending.length, 1, 'nothing is sent while failed')
  assert.equal(session.getSnapshot().save, 'failed')
  session.retry()
  await flush()
  assert.equal(pending[1]!.event, session.getSnapshot().events[0], 'the failed event is sent first')
  pending[1]!.resolve()
  await flush()
  pending[2]!.resolve()
  await flush()
  assert.deepEqual(recorded.map(event => event.type === 'stop.viewed' && event.stopId), ['default-name', 'readme'])
  assert.deepEqual([session.getSnapshot().save, session.getSnapshot().saveError], ['saved', null])
})

await test('refused commands change nothing, and a disposed session stops sending', async () => {
  const { session, pending } = await readySession()
  const before = session.getSnapshot()
  assert.deepEqual(session.dispatch({ type: 'add-comment', stopId: 'readme', target: { kind: 'stop' }, body: ' ' }), { ok: false, error: 'empty' })
  assert.equal(session.getSnapshot(), before)
  session.dispatch({ type: 'view-stop', stopId: 'readme' })
  await flush()
  session.dispose()
  pending[0]!.resolve()
  await flush()
  assert.equal(session.getSnapshot().saved, 0)
})

await test('a failed load is reported and can be retried', async () => {
  let attempts = 0
  const session = new ReviewSession(review, {
    load: async () => {
      if (++attempts === 1) throw new Error('boom')
      return []
    },
    append: async () => {},
  }, fixedEnvironment())
  await session.start()
  assert.deepEqual(session.getSnapshot().load, { status: 'failed', message: 'Something went wrong while saving.' })
  await session.start()
  assert.equal(session.getSnapshot().load.status, 'ready')
})
