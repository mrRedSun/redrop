import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Result } from 'effect'
import { decodeReviewEvents, eventLine, type ReviewEvent } from '../contract/events.ts'
import { anchorKey } from '../guide/anchors.ts'
import { commandToEvent, type ReviewCommand } from './commands.ts'
import { lineThreads, openItems, optionLabel, reviewTally, stopComments, stopProgress } from './selectors.ts'
import { applyEvent, emptyReviewState, foldEvents, type ReviewState } from './state.ts'
import { fixedEnvironment, tinyReview } from './test-support.ts'

const review = tinyReview()

/** Run commands in order, as the session does, and return the events and final state. */
function run(commands: readonly ReviewCommand[], initial: ReviewState = emptyReviewState) {
  const env = fixedEnvironment()
  let state = initial
  const events: ReviewEvent[] = []
  for (const command of commands) {
    const result = commandToEvent(review, state, command, env)
    assert.ok(result.ok, `${command.type} refused: ${result.ok ? '' : result.error}`)
    if (result.event) {
      events.push(result.event)
      state = applyEvent(state, result.event)
    }
  }
  return { state, events }
}

const line = { kind: 'line', path: 'greet.go', side: 'new', start: 4, end: 6 } as const

await test('comments are added, edited and deleted, and threads sit under their last line', () => {
  const { state, events } = run([
    { type: 'add-comment', stopId: 'default-name', target: line, body: '  Why not trim?  ' },
    { type: 'add-comment', stopId: 'default-name', target: { kind: 'stop' }, body: 'Looks fine overall.' },
  ])
  const [lineComment, stopComment] = [...state.comments.values()]
  assert.equal(lineComment!.body, 'Why not trim?')
  assert.deepEqual(lineThreads(state).get(anchorKey('greet.go', 'new', 6))?.map(comment => comment.id), [lineComment!.id])
  assert.deepEqual(stopComments(state, 'default-name').map(comment => comment.body), ['Looks fine overall.'])

  const edited = run([{ type: 'edit-comment', commentId: lineComment!.id, body: 'Why not strings.TrimSpace?' }], state)
  assert.equal(edited.state.comments.get(lineComment!.id)!.body, 'Why not strings.TrimSpace?')
  assert.notEqual(edited.state.comments.get(lineComment!.id)!.editedAt, null)
  const deleted = run([{ type: 'delete-comment', commentId: stopComment!.id }], edited.state)
  assert.equal(deleted.state.comments.size, 1)
  assert.deepEqual(events.map(event => event.type), ['comment.added', 'comment.added'])
})

await test('answers and verdicts replace earlier ones, and unchanged values emit nothing', () => {
  const { state, events } = run([
    { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'Yes' },
    { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'Yes ' },
    { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'No, keep them' },
    { type: 'set-verdict', stopId: 'default-name', verdict: 'question' },
    { type: 'set-verdict', stopId: 'default-name', verdict: 'question' },
    { type: 'set-verdict', stopId: 'readme', verdict: 'looks-good' },
    { type: 'set-verdict', stopId: 'readme', verdict: null },
  ])
  assert.deepEqual(events.map(event => event.type), ['answer.set', 'answer.set', 'verdict.set', 'verdict.set', 'verdict.set'])
  assert.equal(state.answers.get('spaces')!.body, 'No, keep them')
  assert.equal(state.verdicts.get('default-name'), 'question')
  assert.equal(state.verdicts.has('readme'), false)
  const cleared = run([{ type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: '' }], state)
  assert.equal(cleared.state.answers.has('spaces'), false)
})

await test('an option counts without a note and can change or clear independently', () => {
  const pick = { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: 'trim', body: '' } as const
  const { state, events } = run([pick, pick, { ...pick, optionId: 'keep' }])
  assert.equal(events.length, 2)
  assert.equal(openItems(review, state).unanswered.length, 0)
  assert.equal(optionLabel(review.stops[0]!.stop.questions[0]!, state.answers.get('spaces')!.optionId), 'Keep spaces')
  assert.deepEqual(foldEvents(events), state)
  assert.ok(Result.isSuccess(decodeReviewEvents(events)))
  assert.ok(Result.isFailure(decodeReviewEvents([{ ...events[0], optionId: undefined }])))
  const noted = run([{ ...pick, body: ' Good default ' }], state).state
  assert.equal(noted.answers.get('spaces')!.body, 'Good default')
  assert.equal(run([{ ...pick, optionId: null }], noted).state.answers.size, 0)
})

await test('stops are viewed once, and progress counts what the reviewer did', () => {
  const { state, events } = run([
    { type: 'view-stop', stopId: 'default-name' },
    { type: 'view-stop', stopId: 'default-name' },
    { type: 'add-comment', stopId: 'default-name', target: line, body: 'a' },
    { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'b' },
  ])
  assert.equal(events.filter(event => event.type === 'stop.viewed').length, 1)
  assert.deepEqual(stopProgress(state, review.stops[0]!), { viewed: true, verdict: null, comments: 1, answered: 1, questions: 1 })
  assert.deepEqual(reviewTally(review, state), { viewed: 1, comments: 1, answered: 1, questions: 1 })
  const open = openItems(review, state)
  assert.deepEqual(open.unvisited.map(stop => stop.stop.id), ['readme'])
  assert.deepEqual(open.unanswered, [])
  assert.deepEqual(open.withoutVerdict.map(stop => stop.stop.id), ['default-name', 'readme'])
})

await test('finishing freezes everything but viewing, until the review is reopened', () => {
  const { state } = run([
    { type: 'add-comment', stopId: 'default-name', target: line, body: 'a' },
    { type: 'finish', verdict: 'request-changes', summary: '  Trim the name.  ' },
  ])
  assert.deepEqual(state.finished && [state.finished.verdict, state.finished.summary], ['request-changes', 'Trim the name.'])
  const env = fixedEnvironment()
  const commentId = [...state.comments.keys()][0]!
  for (const command of [
    { type: 'add-comment', stopId: 'default-name', target: line, body: 'late' },
    { type: 'edit-comment', commentId, body: 'late' },
    { type: 'delete-comment', commentId },
    { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'late' },
    { type: 'set-verdict', stopId: 'readme', verdict: 'looks-good' },
    { type: 'finish', verdict: 'approve', summary: '' },
  ] satisfies ReviewCommand[]) {
    assert.deepEqual(commandToEvent(review, state, command, env), { ok: false, error: 'finished' }, command.type)
  }
  assert.ok(commandToEvent(review, state, { type: 'view-stop', stopId: 'readme' }, env).ok)
  const reopened = run([{ type: 'reopen' }], state)
  assert.equal(reopened.state.finished, null)
  assert.deepEqual(commandToEvent(review, reopened.state, { type: 'reopen' }, env), { ok: false, error: 'not-finished' })
})

await test('commands are checked against the guide and the limits', () => {
  const env = fixedEnvironment()
  const refused = (command: ReviewCommand) => {
    const result = commandToEvent(review, emptyReviewState, command, env)
    return result.ok ? null : result.error
  }
  assert.equal(refused({ type: 'add-comment', stopId: 'nope', target: line, body: 'x' }), 'unknown-stop')
  assert.equal(refused({ type: 'add-comment', stopId: 'readme', target: line, body: '   ' }), 'empty')
  assert.equal(refused({ type: 'add-comment', stopId: 'readme', target: line, body: 'x'.repeat(10001) }), 'too-long')
  assert.equal(refused({ type: 'add-comment', stopId: 'readme', target: { ...line, start: 7, end: 6 }, body: 'x' }), 'invalid-lines')
  assert.equal(refused({ type: 'add-comment', stopId: 'readme', target: { ...line, start: 1, end: 401 }, body: 'x' }), 'invalid-lines')
  assert.equal(refused({ type: 'set-answer', stopId: 'readme', questionId: 'spaces', optionId: null, body: 'x' }), 'unknown-question')
  assert.equal(refused({ type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: 'other', body: '' }), 'unknown-option')
  assert.equal(refused({ type: 'edit-comment', commentId: 'missing-1', body: 'x' }), 'unknown-comment')
  assert.equal(refused({ type: 'view-stop', stopId: 'nope' }), 'unknown-stop')
})

await test('the reducer ignores events that no longer apply, so any stream replays', () => {
  const { events, state } = run([
    { type: 'add-comment', stopId: 'default-name', target: line, body: 'a' },
    { type: 'finish', verdict: 'comment', summary: '' },
  ])
  const late: ReviewEvent = { v: 1, type: 'comment.edited', id: 'late-edit-1', at: '2026-12-14T11:00:00Z', commentId: 'unknown-1', body: 'x' }
  assert.equal(applyEvent(state, late), state)
  assert.deepEqual(foldEvents([...events, late]), state)
  const duplicate = events[0]!
  assert.equal(applyEvent(state, duplicate), state)
})

await test('events round-trip through their Schema as one JSON line each', () => {
  const { events } = run([
    { type: 'view-stop', stopId: 'default-name' },
    { type: 'add-comment', stopId: 'default-name', target: line, body: 'Multi\nline' },
    { type: 'set-verdict', stopId: 'default-name', verdict: 'needs-changes' },
    { type: 'finish', verdict: 'approve', summary: 'Ship it' },
    { type: 'reopen' },
  ])
  for (const event of events) assert.ok(!eventLine(event).includes('\n'))
  const decoded = decodeReviewEvents(JSON.parse(JSON.stringify(events)))
  assert.ok(Result.isSuccess(decoded))
  assert.deepEqual(decoded.success, events)
  assert.match(eventLine(events[1]!), /^\{"v":1,"type":"comment.added","id":/)
  assert.ok(Result.isFailure(decodeReviewEvents([{ ...events[0], extra: true }])))
  assert.ok(Result.isFailure(decodeReviewEvents([{ ...events[1], target: { ...line, end: 1 } }])))
})
