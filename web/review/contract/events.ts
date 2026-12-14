// What a reviewer produces, version 1 (docs/DESIGN.md "Review guides"). The
// page sends one request event at a time; the server checks it against the
// guide and the round, assigns its sequence number and time, derives the
// code quote of a line comment from the stored diff, and returns the
// committed event. Events carry no navigation (there is no stop.viewed) and
// finishing is final (there is no review.reopened). internal/review (Go) is
// the other side of this contract; internal/review/testdata/events.json is
// decoded by both.
import { Schema, SchemaGetter } from 'effect'
import { REVIEW_LIMITS } from './limits.ts'
import { GuideId, Line, Path, Side, Timestamp } from './guide.ts'
import { codePoints, isBlank, isEventId, isMultiline, isSingleLine, storedText } from './text.ts'

export const EVENT_VERSION = 1 as const

/** 22 random base64url characters (132 bits): event ids and comment ids. */
export const EventId = Schema.String.check(Schema.makeFilter(value => isEventId(value)
  ? undefined
  : 'Expected an id of 22 letters, digits, dashes or underscores'))

const responseFilter = (min: number) => Schema.makeFilter((value: string) => {
  const length = codePoints(value)
  if (length < min || isBlank(value) !== (length === 0)) return min > 0 ? 'Expected text' : 'Expected no surrounding whitespace'
  if (length > REVIEW_LIMITS.responseChars) return `Expected at most ${REVIEW_LIMITS.responseChars} characters`
  return isMultiline(value) ? undefined : 'Expected no control, invisible or bidirectional characters'
})
const nameFilter = Schema.makeFilter((value: string) => {
  const length = codePoints(value)
  return length >= 1 && length <= REVIEW_LIMITS.nameChars && isSingleLine(value) && !isBlank(value)
    ? undefined
    : `Expected a name of 1 to ${REVIEW_LIMITS.nameChars} characters on one line`
})

/**
 * Text the server committed, cleaned on the way in as internal/review reads a stored event
 * (storedText): a character the page refuses in what it sends shows sanitised in what it
 * receives, instead of refusing the whole event or round.
 */
const stored = (multiline: boolean) => Schema.String.pipe(Schema.decode({
  decode: SchemaGetter.transform((value: string) => storedText(value, multiline)),
  encode: SchemaGetter.transform((value: string) => value),
}))

const Body = Schema.String.check(responseFilter(1))
const OptionalBody = Schema.String.check(responseFilter(0))
const StoredBody = stored(true).check(responseFilter(1))
const StoredOptionalBody = stored(true).check(responseFilter(0))

/** The reviewer's optional display name: unverified, chosen by whoever types it. */
export const DisplayName = Schema.String.check(nameFilter)
const StoredDisplayName = stored(false).check(nameFilter)

/** Lines of one side of one file. A single line has start equal to end. */
export const LineTarget = Schema.Struct({
  kind: Schema.Literal('line'),
  path: Path,
  side: Side,
  start: Line,
  end: Line,
}).check(Schema.makeFilter(target => {
  if (target.end < target.start) return { path: ['end'], issue: 'Expected end to be at least start' }
  if (target.end - target.start >= REVIEW_LIMITS.commentLines) {
    return { path: ['end'], issue: `Expected at most ${REVIEW_LIMITS.commentLines} lines` }
  }
  return undefined
}))
export type LineTarget = typeof LineTarget.Type

/** The stop as a whole. */
export const StopTarget = Schema.Struct({ kind: Schema.Literal('stop') })
export type StopTarget = typeof StopTarget.Type

export const CommentTarget = Schema.Union([LineTarget, StopTarget])
export type CommentTarget = typeof CommentTarget.Type

/** The code a line comment points at, from the stored diff; display evidence, not a patch. */
export const Quote = Schema.Struct({
  text: Schema.String.check(Schema.makeFilter(value => new TextEncoder().encode(value).byteLength <= REVIEW_LIMITS.quoteBytes
    ? undefined
    : `Expected at most ${REVIEW_LIMITS.quoteBytes} bytes`)),
  truncated: Schema.Boolean,
})
export type Quote = typeof Quote.Type

export const StopVerdict = Schema.Literals(['looks-good', 'needs-changes', 'question'])
export type StopVerdict = typeof StopVerdict.Type
export const STOP_VERDICTS: readonly StopVerdict[] = StopVerdict.literals
export const isStopVerdict = Schema.is(StopVerdict)

export const ReviewVerdict = Schema.Literals(['approve', 'request-changes', 'comment'])
export type ReviewVerdict = typeof ReviewVerdict.Type
export const REVIEW_VERDICTS: readonly ReviewVerdict[] = ReviewVerdict.literals
export const isReviewVerdict = Schema.is(ReviewVerdict)

// Each type's own fields, shared by the request and the committed form. The request checks
// its text strictly; the committed form reads it as stored text.
const commentAdded = { type: Schema.Literal('comment.added'), commentId: EventId, stopId: GuideId, target: CommentTarget, body: Body }
const commentEdited = { type: Schema.Literal('comment.edited'), commentId: EventId, body: Body }
const commentDeleted = { type: Schema.Literal('comment.deleted'), commentId: EventId }
/** The latest answer replaces earlier ones: a chosen option (or null) and a note; null and an empty note clear it. */
const answerSet = { type: Schema.Literal('answer.set'), stopId: GuideId, questionId: GuideId, optionId: Schema.NullOr(GuideId), body: OptionalBody }
/** Null clears the stop's verdict. */
const verdictSet = { type: Schema.Literal('verdict.set'), stopId: GuideId, verdict: Schema.NullOr(StopVerdict) }
/** Final: nothing changes after it. A second round is a new version. */
const reviewFinished = { type: Schema.Literal('review.finished'), verdict: ReviewVerdict, summary: OptionalBody }

const requestEnvelope = { v: Schema.Literal(EVENT_VERSION), id: EventId, name: Schema.optionalKey(DisplayName) }
const committedEnvelope = { v: Schema.Literal(EVENT_VERSION), id: EventId, name: Schema.optionalKey(StoredDisplayName), at: Timestamp }

/** What the page sends: no time and no quote, which the server supplies. */
export const ReviewEventRequest = Schema.Union([
  Schema.Struct({ ...requestEnvelope, ...commentAdded }),
  Schema.Struct({ ...requestEnvelope, ...commentEdited }),
  Schema.Struct({ ...requestEnvelope, ...commentDeleted }),
  Schema.Struct({ ...requestEnvelope, ...answerSet }),
  Schema.Struct({ ...requestEnvelope, ...verdictSet }),
  Schema.Struct({ ...requestEnvelope, ...reviewFinished }),
])
export type ReviewEventRequest = typeof ReviewEventRequest.Type

/** A line comment as committed carries its quote; a stop comment never does. */
export const CommentAdded = Schema.Struct({ ...committedEnvelope, ...commentAdded, body: StoredBody, quote: Schema.optionalKey(Quote) })
  .check(Schema.makeFilter(event => (event.target.kind === 'line') === (event.quote !== undefined)
    ? undefined
    : { path: ['quote'], issue: 'Expected a quote on a line comment, and only there' }))

/** An event as the server committed it. */
export const ReviewEvent = Schema.Union([
  CommentAdded,
  Schema.Struct({ ...committedEnvelope, ...commentEdited, body: StoredBody }),
  Schema.Struct({ ...committedEnvelope, ...commentDeleted }),
  Schema.Struct({ ...committedEnvelope, ...answerSet, body: StoredOptionalBody }),
  Schema.Struct({ ...committedEnvelope, ...verdictSet }),
  Schema.Struct({ ...committedEnvelope, ...reviewFinished, summary: StoredOptionalBody }),
])
export type ReviewEvent = typeof ReviewEvent.Type
export type ReviewEventType = ReviewEvent['type']

/** Decodes an untrusted committed event; unknown keys are refused. */
export const decodeReviewEvent = Schema.decodeUnknownResult(ReviewEvent, { onExcessProperty: 'error' })

/** A committed event with its place in the round. */
export const CommittedEvent = Schema.Struct({ seq: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: REVIEW_LIMITS.roundEvents })), event: ReviewEvent })
export type CommittedEvent = typeof CommittedEvent.Type

// --- the round's current state, as POST /__redrop/review/state returns it ---

export const ProjectedComment = Schema.Struct({
  commentId: EventId,
  stopId: GuideId,
  target: CommentTarget,
  quote: Schema.optionalKey(Quote),
  body: StoredBody,
  name: Schema.optionalKey(StoredDisplayName),
  createdAt: Timestamp,
  editedAt: Schema.NullOr(Timestamp),
})
export const ProjectedAnswer = Schema.Struct({ stopId: GuideId, questionId: GuideId, optionId: Schema.NullOr(GuideId), body: StoredOptionalBody, name: Schema.optionalKey(StoredDisplayName), at: Timestamp })
export const ProjectedVerdict = Schema.Struct({ stopId: GuideId, verdict: StopVerdict, name: Schema.optionalKey(StoredDisplayName), at: Timestamp })
export const ProjectedFinish = Schema.Struct({ verdict: ReviewVerdict, summary: StoredOptionalBody, name: Schema.optionalKey(StoredDisplayName), at: Timestamp })

/** Live comments, latest answers and verdicts, and the finish: no deleted or replaced text. */
export const ReviewProjection = Schema.Struct({
  comments: Schema.Array(ProjectedComment),
  answers: Schema.Array(ProjectedAnswer),
  verdicts: Schema.Array(ProjectedVerdict),
  finished: Schema.NullOr(ProjectedFinish),
})
export type ReviewProjection = typeof ReviewProjection.Type

/** open: takes responses; finished: final; superseded: a newer version replaced this round. */
export const RoundState = Schema.Literals(['open', 'finished', 'superseded'])
export type RoundState = typeof RoundState.Type

export const StateResponse = Schema.Struct({
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  state: RoundState,
  lastSeq: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: REVIEW_LIMITS.roundEvents })),
  review: ReviewProjection,
})
export type StateResponse = typeof StateResponse.Type

export const decodeStateResponse = Schema.decodeUnknownResult(StateResponse, { onExcessProperty: 'error' })
export const decodeCommittedEvent = Schema.decodeUnknownResult(CommittedEvent, { onExcessProperty: 'error' })

/** One line of the agent's stream (the response field of `redrop review wait --json`). */
export function eventLine(event: ReviewEvent): string {
  return JSON.stringify(event)
}
