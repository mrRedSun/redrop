import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReviewEventRequest } from '../contract/events.ts'
import { anchorKey } from '../guide/anchors.ts'
import { commandToEvent, type ReviewCommand } from './commands.ts'
import { lineThreads, openItems, reviewTally, stopComments, stopProgress } from './selectors.ts'
import { applyEvent, emptyReviewState, foldEvents, stateFromProjection, type FoldableEvent, type ReviewState } from './state.ts'
import { fixedEnvironment, tinyReview } from './test-support.ts'

const review = tinyReview()
const AT = '2026-12-14T10:00:00Z'

/** Run commands in order, folding each event as the server would commit it. */
function run(commands: readonly ReviewCommand[], initial: ReviewState = emptyReviewState) {
  const env = fixedEnvironment()
  let state = initial
  const events: ReviewEventRequest[] = []
  for (const command of commands) {
    const result = commandToEvent(review, state, command, env)
    assert.ok(result.ok, `${command.type} refused: ${result.ok ? '' : result.error}`)
    if (result.event) {
      events.push(result.event)
      state = applyEvent(state, { ...result.event, at: AT })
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
  assert.ok(events.every(event => !('at' in event)), 'requests carry no time: the server assigns it')
})

await test('answers and verdicts replace earlier ones, and unchanged values emit nothing', () => {
  const { state, events } = run([
    { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'Yes' },
    { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'Yes ' },
    { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'No, keep them' },
    { type: 'set-verdict', stopId: 'default-name', verdict: 'question' },
    { type: 'set-verdict', stopId: 'default-name', verdict: 'question' },
    { type: 'set-verdict', stopId: 'docs', verdict: 'looks-good' },
    { type: 'set-verdict', stopId: 'docs', verdict: null },
  ])
  assert.deepEqual(events.map(event => event.type), ['answer.set', 'answer.set', 'verdict.set', 'verdict.set', 'verdict.set'])
  assert.equal(state.answers.get('spaces')!.body, 'No, keep them')
  assert.equal(state.verdicts.get('default-name'), 'question')
  assert.equal(state.verdicts.has('docs'), false)
  const cleared = run([{ type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: '' }], state)
  assert.equal(cleared.state.answers.has('spaces'), false)
})

await test('answers choose an option, keep a note, and clear only with neither', () => {
  const { state } = run([{ type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: 'exact', body: '' }])
  assert.deepEqual([state.answers.get('spaces')!.optionId, state.answers.get('spaces')!.body], ['exact', ''])
  const noted = run([{ type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: 'exact', body: 'Callers trim.' }], state)
  assert.equal(noted.events.length, 1)
  const same = run([{ type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: 'exact', body: 'Callers trim.' }], noted.state)
  assert.equal(same.events.length, 0, 'an unchanged answer sends nothing')
  const cleared = run([{ type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: '' }], noted.state)
  assert.equal(cleared.state.answers.has('spaces'), false)
  const refused = commandToEvent(review, emptyReviewState, { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: 'maybe', body: '' }, fixedEnvironment())
  assert.deepEqual(refused, { ok: false, error: 'unknown-option' })
})

await test('progress counts what the reviewer did; seen stops come from the tab', () => {
  const { state } = run([
    { type: 'add-comment', stopId: 'default-name', target: line, body: 'a' },
    { type: 'set-answer', stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'b' },
  ])
  const seen = { ...state, viewed: new Set(['default-name']) }
  assert.deepEqual(stopProgress(seen, review.stops[0]!), { viewed: true, verdict: null, comments: 1, answered: 1, questions: 1 })
  assert.deepEqual(reviewTally(review, seen), { viewed: 1, comments: 1, answered: 1, questions: 2 })
  const open = openItems(review, seen)
  assert.deepEqual(open.unvisited.map(stop => stop.stop.id), ['docs'])
  assert.deepEqual(open.unanswered.map(item => item.questionId), ['logo'])
  assert.deepEqual(open.withoutVerdict.map(stop => stop.stop.id), ['default-name', 'docs'])
})

await test('finishing is final: nothing changes after it, and there is no reopening', () => {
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
    { type: 'set-verdict', stopId: 'docs', verdict: 'looks-good' },
    { type: 'finish', verdict: 'approve', summary: '' },
  ] satisfies ReviewCommand[]) {
    assert.deepEqual(commandToEvent(review, state, command, env), { ok: false, error: 'finished' }, command.type)
  }
})

await test('commands are checked against the guide and the limits', () => {
  const env = fixedEnvironment()
  const refused = (command: ReviewCommand) => {
    const result = commandToEvent(review, emptyReviewState, command, env)
    return result.ok ? null : result.error
  }
  assert.equal(refused({ type: 'add-comment', stopId: 'nope', target: line, body: 'x' }), 'unknown-stop')
  assert.equal(refused({ type: 'add-comment', stopId: 'docs', target: line, body: '   ' }), 'empty')
  assert.equal(refused({ type: 'add-comment', stopId: 'docs', target: line, body: 'x'.repeat(10001) }), 'too-long')
  assert.equal(refused({ type: 'add-comment', stopId: 'docs', target: line, body: '\u{1F600}'.repeat(10000) }), null, 'code points, not UTF-16 units')
  assert.equal(refused({ type: 'add-comment', stopId: 'docs', target: { ...line, start: 7, end: 6 }, body: 'x' }), 'invalid-lines')
  assert.equal(refused({ type: 'add-comment', stopId: 'docs', target: { ...line, start: 1, end: 401 }, body: 'x' }), 'invalid-lines')
  assert.equal(refused({ type: 'set-answer', stopId: 'docs', questionId: 'spaces', optionId: null, body: 'x' }), 'unknown-question')
  assert.equal(refused({ type: 'edit-comment', commentId: 'missing-1', body: 'x' }), 'unknown-comment')
})

await test('the fold ignores events that no longer apply, so any log replays', () => {
  const { events, state } = run([
    { type: 'add-comment', stopId: 'default-name', target: line, body: 'a' },
    { type: 'finish', verdict: 'comment', summary: '' },
  ])
  const late: FoldableEvent = { v: 1, type: 'comment.edited', id: 'late00000000000000edit', at: AT, commentId: 'unknown00000000000001', body: 'x' }
  assert.equal(applyEvent(state, late), state)
  assert.deepEqual(foldEvents([...events.map(event => ({ ...event, at: AT })), late]), state)
})

await test('a projection becomes the confirmed state', () => {
  const state = stateFromProjection({
    comments: [{ commentId: 'c00000000000000000001', stopId: 'default-name', target: line, quote: { text: 'q', truncated: false }, body: 'b', createdAt: AT, editedAt: null }],
    answers: [{ stopId: 'default-name', questionId: 'spaces', optionId: null, body: 'Yes', at: AT }],
    verdicts: [{ stopId: 'docs', verdict: 'question', at: AT }],
    finished: null,
  })
  assert.equal(state.comments.get('c00000000000000000001')!.quote?.text, 'q')
  assert.equal(state.answers.get('spaces')!.body, 'Yes')
  assert.equal(state.verdicts.get('docs'), 'question')
})
