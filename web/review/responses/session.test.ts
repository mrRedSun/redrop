import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ReviewSession, unsavedCount } from './session.ts'
import { emptyRound, fixedEnvironment, flush, manualTransport, tinyReview } from './test-support.ts'
import type { StateResponse } from '../contract/events.ts'
import { TransportError } from './transport.ts'

const review = tinyReview()

async function readySession(initial: StateResponse = emptyRound) {
  const manual = manualTransport(initial)
  const session = new ReviewSession(review, manual.transport, fixedEnvironment())
  await session.start()
  return { session, ...manual }
}

await test('a session loads the round and refuses commands until it is ready', async () => {
  const manual = manualTransport()
  const session = new ReviewSession(review, manual.transport, fixedEnvironment())
  assert.deepEqual(session.dispatch({ type: 'set-verdict', stopId: 'docs', verdict: 'looks-good' }), { ok: false, error: 'not-ready' })
  const loaded = await readySession({
    ...emptyRound, lastSeq: 3,
    review: { ...emptyRound.review, verdicts: [{ stopId: 'docs', verdict: 'looks-good', at: '2026-12-14T09:00:00Z' }] },
  })
  const snapshot = loaded.session.getSnapshot()
  assert.deepEqual([snapshot.load.status, snapshot.lastSeq, snapshot.round], ['ready', 3, 'open'])
  assert.equal(snapshot.state.verdicts.get('docs'), 'looks-good')
})

await test('seen stops stay in the tab and are never sent', async () => {
  const { session, pending } = await readySession()
  session.markViewed('docs')
  session.markViewed('nope')
  await flush()
  assert.deepEqual([...session.getSnapshot().state.viewed], ['docs'])
  assert.equal(pending.length, 0)
})

await test('events show at once and are sent one at a time, each with the sequence it was decided on', async () => {
  const { session, pending, committed } = await readySession()
  session.dispatch({ type: 'set-verdict', stopId: 'default-name', verdict: 'looks-good' })
  session.dispatch({ type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'Yes' })
  assert.equal(session.getSnapshot().state.verdicts.get('default-name'), 'looks-good')
  assert.equal(session.getSnapshot().confirmed.verdicts.size, 0, 'not confirmed before the server says so')
  assert.equal(unsavedCount(session.getSnapshot()), 2)
  await flush()
  assert.equal(pending.length, 1, 'only the first event is in flight')
  assert.equal(pending[0]!.request.expectedSeq, 0)
  pending[0]!.resolve()
  await flush()
  assert.equal(pending[1]!.request.expectedSeq, 1)
  pending[1]!.resolve()
  await flush()
  assert.deepEqual(committed.map(entry => entry.event.type), ['verdict.set', 'answer.set'])
  const snapshot = session.getSnapshot()
  assert.deepEqual([snapshot.save, snapshot.lastSeq, snapshot.pending.length, snapshot.acknowledged.length], ['saved', 2, 0, 2])
  assert.equal(snapshot.confirmed.answers.get('spaces')!.at, '2026-12-14T10:30:00Z', 'the server time replaces the local one')
})

await test('a failed send stops the outbox until retry, and later events keep their place', async () => {
  const { session, pending, committed } = await readySession()
  session.dispatch({ type: 'set-verdict', stopId: 'docs', verdict: 'question' })
  await flush()
  pending[0]!.reject('Offline')
  await flush()
  assert.deepEqual([session.getSnapshot().save, session.getSnapshot().saveError], ['failed', 'Offline'])
  session.dispatch({ type: 'set-verdict', stopId: 'default-name', verdict: 'needs-changes' })
  await flush()
  assert.equal(pending.length, 1, 'nothing is sent while failed')
  session.retry()
  await flush()
  assert.equal(pending[1]!.request.event.id, pending[0]!.request.event.id, 'a retry sends the same event, with the same id')
  pending[1]!.resolve()
  await flush()
  pending[2]!.resolve()
  await flush()
  assert.deepEqual(committed.map(entry => entry.event.type === 'verdict.set' && entry.event.stopId), ['docs', 'default-name'])
  assert.deepEqual([session.getSnapshot().save, session.getSnapshot().saveError], ['saved', null])
})

await test('a stale round reloads the record and keeps unsent events for the reviewer to send again', async () => {
  const { session, pending, setRound } = await readySession()
  session.dispatch({ type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'Mine' })
  await flush()
  setRound({ ...emptyRound, lastSeq: 1, review: { ...emptyRound.review, answers: [{ stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'Theirs', at: '2026-12-14T09:59:00Z' }] } })
  pending[0]!.reject('changed', 'stale')
  await flush()
  const snapshot = session.getSnapshot()
  assert.deepEqual([snapshot.save, snapshot.lastSeq, snapshot.pending.length], ['failed', 1, 1])
  assert.equal(snapshot.confirmed.answers.get('spaces')!.body, 'Theirs')
  assert.match(snapshot.saveError!, /Another person or tab changed this review/)
  session.retry()
  await flush()
  assert.equal(pending[1]!.request.expectedSeq, 1, 'sent again against the new sequence')
})

await test('a finish shows only once acknowledged, and the round closes', async () => {
  const { session, pending } = await readySession()
  session.dispatch({ type: 'finish', verdict: 'approve', summary: 'Ship it' })
  assert.equal(session.getSnapshot().state.finished, null)
  assert.equal(session.getSnapshot().finishing, true)
  assert.deepEqual(session.dispatch({ type: 'set-verdict', stopId: 'docs', verdict: 'question' }), { ok: false, error: 'finished' })
  await flush()
  pending[0]!.reject('Offline')
  await flush()
  assert.equal(session.getSnapshot().state.finished, null, 'a network error never shows a finished review')
  session.retry()
  await flush()
  pending[1]!.resolve()
  await flush()
  assert.equal(session.getSnapshot().state.finished?.verdict, 'approve')
  assert.equal(session.getSnapshot().round, 'finished')
})

await test('refused commands change nothing, and a disposed session stops sending', async () => {
  const { session, pending } = await readySession()
  const before = session.getSnapshot()
  assert.deepEqual(session.dispatch({ type: 'add-comment', stopId: 'docs', target: { kind: 'stop' }, body: ' ' }), { ok: false, error: 'empty' })
  assert.equal(session.getSnapshot(), before)
  session.dispatch({ type: 'set-verdict', stopId: 'docs', verdict: 'looks-good' })
  await flush()
  session.dispose()
  pending[0]!.resolve()
  await flush()
  assert.equal(session.getSnapshot().lastSeq, 0)
})

await test('a closed round takes no commands', async () => {
  const { session } = await readySession({ ...emptyRound, state: 'superseded' })
  assert.deepEqual(session.dispatch({ type: 'set-verdict', stopId: 'docs', verdict: 'looks-good' }), { ok: false, error: 'finished' })
})

await test('a round that closes under the tab drops unsent events but keeps the page', async () => {
  const { session, pending, setRound } = await readySession()
  session.dispatch({ type: 'set-verdict', stopId: 'docs', verdict: 'looks-good' })
  session.dispatch({ type: 'set-verdict', stopId: 'default-name', verdict: 'question' })
  await flush()
  setRound({ ...emptyRound, state: 'finished', lastSeq: 4 })
  pending[0]!.reject('This review is finished or has a newer version.', 'closed')
  await flush()
  const snapshot = session.getSnapshot()
  assert.deepEqual([snapshot.load.status, snapshot.round, snapshot.lastSeq, snapshot.pending.length, snapshot.save], ['ready', 'finished', 4, 0, 'idle'])
  assert.equal(snapshot.closed, 'This review is finished or has a newer version.')
  assert.deepEqual(session.dispatch({ type: 'set-verdict', stopId: 'docs', verdict: null }), { ok: false, error: 'finished' })
  session.retry()
  await flush()
  assert.equal(pending.length, 1, 'nothing is retried once closed')
})

await test('a closed link keeps the loaded page when the reload is refused too', async () => {
  let refuse = false
  let appended = 0
  const session = new ReviewSession(review, {
    load: async () => {
      if (refuse) throw new TransportError('Your access to this page has ended.', 'closed')
      return emptyRound
    },
    append: async () => {
      appended++
      refuse = true
      throw new TransportError('changed', 'stale')
    },
  }, fixedEnvironment())
  await session.start()
  session.dispatch({ type: 'set-verdict', stopId: 'docs', verdict: 'looks-good' })
  await flush()
  const snapshot = session.getSnapshot()
  assert.equal(appended, 1)
  assert.deepEqual([snapshot.load.status, snapshot.closed, snapshot.pending.length], ['ready', 'Your access to this page has ended.', 0])
})

await test('a display name goes with every later event, and can be cleared', async () => {
  const { session, pending } = await readySession()
  session.setName('Sam')
  session.dispatch({ type: 'set-verdict', stopId: 'docs', verdict: 'looks-good' })
  session.setName('')
  session.dispatch({ type: 'set-verdict', stopId: 'default-name', verdict: 'question' })
  await flush()
  pending[0]!.resolve()
  await flush()
  assert.deepEqual(pending.map(entry => entry.request.event.name), ['Sam', undefined])
  assert.equal(session.getSnapshot().name, null)
})

await test('a failed load is reported and can be retried', async () => {
  let attempts = 0
  const session = new ReviewSession(review, {
    load: async () => {
      if (++attempts === 1) throw new Error('boom')
      return emptyRound
    },
    append: async () => { throw new Error('unused') },
  }, fixedEnvironment())
  await session.start()
  assert.deepEqual(session.getSnapshot().load, { status: 'failed', message: 'Something went wrong while saving.' })
  await session.start()
  assert.equal(session.getSnapshot().load.status, 'ready')
})
