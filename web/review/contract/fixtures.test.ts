// The shared fixtures of internal/review/testdata, run against the page's
// decoder. internal/review (Go) runs the same files, so the server, the CLI
// and the page agree on which guides, diffs and events are valid.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { Result } from 'effect'
import { decodeReviewEvent, decodeStateResponse } from './events.ts'
import { REVIEW_LIMITS } from './limits.ts'
import { parseStrictJson } from './strict-json.ts'
import { isSingleLine } from './text.ts'
import { findFile, quoteLines } from '../guide/anchors.ts'
import { loadReview, loadReviewText } from '../guide/decode.ts'
import { readShared, tinyDiffText, tinyGuideText } from '../testdata/fixtures.ts'

interface Op { readonly op: 'set' | 'remove'; readonly path: readonly (string | number)[]; readonly value?: unknown }
interface Case {
  readonly name: string
  readonly ok: boolean
  readonly file?: string
  readonly guide?: readonly Op[]
  readonly guideText?: string
  readonly guideSuffix?: string
  readonly guideStops?: number
  readonly diff?: readonly (readonly [string, string])[]
  readonly diffText?: string
  readonly diffHex?: boolean
  readonly diffPrefix?: string
  readonly diffSuffix?: string
  readonly keepSha?: boolean
}

function apply(root: Record<string, unknown>, op: Op): void {
  let parent: unknown = root
  for (const key of op.path.slice(0, -1)) parent = (parent as Record<string | number, unknown>)[key]
  const last = op.path[op.path.length - 1]!
  const target = parent as Record<string | number, unknown>
  if (op.op === 'remove') delete target[last]
  else target[last] = op.value
}

function build(c: Case): { guide: Uint8Array; diff: Uint8Array } {
  let diff = tinyDiffText
  for (const [from, to] of c.diff ?? []) {
    assert.ok(diff.includes(from), `${c.name}: the diff has no ${from}`)
    diff = diff.replace(from, to)
  }
  let diffBytes = new TextEncoder().encode(diff)
  if (c.diffText !== undefined) diffBytes = c.diffHex ? Uint8Array.from(Buffer.from(c.diffText, 'hex')) : new TextEncoder().encode(c.diffText)
  diffBytes = Buffer.concat([Buffer.from(c.diffPrefix ?? ''), diffBytes, Buffer.from(c.diffSuffix ?? '')])
  if (c.guideText !== undefined) return { guide: new TextEncoder().encode(c.guideText), diff: diffBytes }
  const guide = JSON.parse(tinyGuideText) as Record<string, unknown> & { stops: Record<string, unknown>[] }
  for (const op of c.guide ?? []) apply(guide, op)
  if (c.guideStops) {
    const last = guide.stops[guide.stops.length - 1]!
    for (let index = guide.stops.length; index < c.guideStops; index++) guide.stops.push({ ...last, id: `extra-${index}`, questions: [] })
  }
  if (!c.keepSha) guide.diffSha256 = createHash('sha256').update(diffBytes).digest('hex')
  return { guide: new TextEncoder().encode(JSON.stringify(guide) + (c.guideSuffix ?? '')), diff: diffBytes }
}

const cases = (JSON.parse(readShared('cases.json')) as { cases: Case[] }).cases

for (const c of cases) {
  await test(`shared guide fixture: ${c.name}`, () => {
    const { guide, diff } = build(c)
    const result = loadReview(guide, diff)
    if (c.ok) {
      assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems))
      return
    }
    assert.ok(!result.ok, 'expected a refusal')
    assert.equal(result.problems[0]!.file, c.file, JSON.stringify(result.problems))
  })
}

interface EventFixtures {
  readonly cases: readonly { readonly name: string; readonly ok: boolean; readonly event: unknown; readonly want?: Readonly<Record<string, string>> }[]
  readonly quotes: readonly { readonly target: { path: string; side: 'old' | 'new'; start: number; end: number }; readonly quote: unknown }[]
}
const events = JSON.parse(readShared('events.json')) as EventFixtures

for (const c of events.cases) {
  await test(`shared event fixture: ${c.name}`, () => {
    const decoded = decodeReviewEvent(c.event)
    assert.equal(Result.isSuccess(decoded), c.ok)
    if (!Result.isSuccess(decoded)) return
    for (const [key, want] of Object.entries(c.want ?? {})) assert.equal((decoded.success as Record<string, unknown>)[key], want, key)
  })
}

// state-bidi.json is the state the server returned after a reviewer posted LRM, RLM and ALM
// (internal/app TestReviewBidiMarksAreRemoved): the server removes them, and the page loads it.
await test('the server state after bidirectional marks loads', () => {
  const state = decodeStateResponse(JSON.parse(readShared('state-bidi.json')))
  assert.ok(Result.isSuccess(state), String(Result.isFailure(state) && state.failure))
  assert.equal(state.success.review.comments[0]!.body, 'looks fine ok')
  assert.equal(state.success.review.answers[0]!.name, 'Sam')
})

// A state stored before the server removed the marks still loads, its text sanitised.
await test('a state with bidirectional marks in its text loads sanitised', () => {
  const marked = readShared('state-bidi.json')
    .replace('"looks fine ok"', '"looks fine\\u200f ok"')
    .replace('"name":"Sam"', '"name":"Sam\\u200e"')
    .replace('"body":"Yes."', '"body":"\\u061c"')
  assert.notEqual(marked, readShared('state-bidi.json'))
  const state = decodeStateResponse(JSON.parse(marked))
  assert.ok(Result.isSuccess(state), String(Result.isFailure(state) && state.failure))
  assert.equal(state.success.review.comments[0]!.body, 'looks fine ok')
  assert.equal(state.success.review.comments[0]!.name, 'Sam')
  assert.equal(state.success.review.answers[0]!.body, '\ufffd')
})

// A duplicate member name is quoted cleaned and at most 64 characters long, as Go quotes it.
await test('a duplicate member name is quoted cleaned and bounded', () => {
  const name = JSON.stringify('a\u001b[2J\u202e\u200f' + 'x'.repeat(200))
  assert.throws(() => parseStrictJson(`{${name}:1,${name}:2}`, 16), (error: Error) => {
    const quoted = /member "([^"]*)" appears twice/.exec(error.message)
    return quoted !== null && isSingleLine(quoted[1]!) && quoted[1] === 'a[2J' + 'x'.repeat(60)
  })
})

await test('shared quote fixtures derive the same quotes as the server', () => {
  const loaded = loadReviewText(tinyGuideText, tinyDiffText)
  assert.ok(loaded.ok)
  for (const { target, quote } of events.quotes) {
    const file = findFile(loaded.review.diff, target.path)
    assert.deepEqual(file && quoteLines(file, target.side, target.start, target.end), quote, JSON.stringify(target))
  }
})

await test('the JSON Schema carries the page limits', () => {
  const schema = JSON.parse(readShared('../guide.schema.json')) as Record<string, any>
  const stop = schema.$defs.stop.properties
  assert.deepEqual([
    schema.properties.title.maxLength, schema.properties.tldr.maxLength, schema.properties.overview.maxLength, schema.properties.stops.maxItems,
    stop.headline.maxLength, stop.summary.maxLength, stop.excerpts.maxItems, stop.questions.maxItems, stop.files.maxItems, stop.notes.maxItems,
    stop.attention.oneOf[1].properties.note.maxLength, stop.excerpts.items.properties.caption.maxLength, stop.files.items.properties.note.maxLength,
    stop.notes.items.properties.title.maxLength, stop.notes.items.properties.body.maxLength, stop.questions.items.properties.text.maxLength,
    schema.$defs.path.maxLength, schema.$defs.line.maximum,
  ], [
    REVIEW_LIMITS.titleChars, REVIEW_LIMITS.tldrChars, REVIEW_LIMITS.overviewChars, REVIEW_LIMITS.stops,
    REVIEW_LIMITS.headlineChars, REVIEW_LIMITS.summaryChars, REVIEW_LIMITS.excerptsPerStop, REVIEW_LIMITS.questionsPerStop, REVIEW_LIMITS.filesPerStop, REVIEW_LIMITS.notesPerStop,
    REVIEW_LIMITS.attentionChars, REVIEW_LIMITS.captionChars, REVIEW_LIMITS.fileNoteChars,
    REVIEW_LIMITS.noteTitleChars, REVIEW_LIMITS.noteBodyChars, REVIEW_LIMITS.questionChars,
    REVIEW_LIMITS.pathChars, REVIEW_LIMITS.maxLine,
  ])
})
