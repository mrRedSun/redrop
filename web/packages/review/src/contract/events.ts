// What a reviewer produces, version 1 (docs/DESIGN.md "Review guides"). The
// page sends one request event at a time; the server checks it against the
// guide and the round, assigns its sequence number and time, derives the
// code quote of a line comment from the stored diff, and returns the
// committed event. Events carry no navigation (there is no stop.viewed) and
// finishing is final (there is no review.reopened). internal/review (Go) is
// the other side of this contract; internal/review/testdata/events.json is
// decoded by both.
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import {
  array, boolean, decode, int, isOneOf, literal, map, nullOr, optional, refine, string, struct, tagged, type Infer,
} from './decoder.ts'
import { GuideId, Line, Path, Side, Timestamp } from './guide.ts'
import { codePoints, isBlank, isEventId, isMultiline, isSingleLine, storedText } from './text.ts'

export const EVENT_VERSION = 1 as const

/** 22 random base64url characters (132 bits): event ids and comment ids. */
export const EventId = refine(string, value => isEventId(value)
  ? undefined
  : 'Expected an id of 22 letters, digits, dashes or underscores')

const responseRule = (min: number) => (value: string) => {
  const length = codePoints(value)
  if (length < min || isBlank(value) !== (length === 0)) return min > 0 ? 'Expected text' : 'Expected no surrounding whitespace'
  if (length > REVIEW_LIMITS.responseChars) return `Expected at most ${REVIEW_LIMITS.responseChars} characters`
  return isMultiline(value) ? undefined : 'Expected no control, invisible or bidirectional characters'
}
const nameRule = (value: string) => {
  const length = codePoints(value)
  return length >= 1 && length <= REVIEW_LIMITS.nameChars && isSingleLine(value) && !isBlank(value)
    ? undefined
    : `Expected a name of 1 to ${REVIEW_LIMITS.nameChars} characters on one line`
}

/**
 * Text the server committed, cleaned on the way in as internal/review reads a stored event
 * (storedText): a character the page refuses in what it sends shows sanitised in what it
 * receives, instead of refusing the whole event or round.
 */
const stored = (multiline: boolean) => map(string, value => storedText(value, multiline))

const Body = refine(string, responseRule(1))
const OptionalBody = refine(string, responseRule(0))
const StoredBody = refine(stored(true), responseRule(1))
const StoredOptionalBody = refine(stored(true), responseRule(0))

/** The reviewer's optional display name: unverified, chosen by whoever types it. */
export const DisplayName = refine(string, nameRule)
const StoredDisplayName = refine(stored(false), nameRule)

/** Lines of one side of one file. A single line has start equal to end. */
export const LineTarget = refine(struct({
  kind: literal('line'),
  path: Path,
  side: Side,
  start: Line,
  end: Line,
}), target => {
  if (target.end < target.start) return [{ path: ['end'], message: 'Expected end to be at least start' }]
  if (target.end - target.start >= REVIEW_LIMITS.commentLines) {
    return [{ path: ['end'], message: `Expected at most ${REVIEW_LIMITS.commentLines} lines` }]
  }
  return undefined
})
export type LineTarget = Infer<typeof LineTarget>

/** The stop as a whole. */
export const StopTarget = struct({ kind: literal('stop') })
export type StopTarget = Infer<typeof StopTarget>

export const CommentTarget = tagged('kind', { line: LineTarget, stop: StopTarget })
export type CommentTarget = Infer<typeof CommentTarget>

/** The code a line comment points at, from the stored diff; display evidence, not a patch. */
export const Quote = struct({
  text: refine(string, value => new TextEncoder().encode(value).byteLength <= REVIEW_LIMITS.quoteBytes
    ? undefined
    : `Expected at most ${REVIEW_LIMITS.quoteBytes} bytes`),
  truncated: boolean,
})
export type Quote = Infer<typeof Quote>

export const STOP_VERDICTS = ['looks-good', 'needs-changes', 'question'] as const
export const StopVerdict = literal(...STOP_VERDICTS)
export type StopVerdict = Infer<typeof StopVerdict>
export const isStopVerdict = isOneOf(STOP_VERDICTS)

export const REVIEW_VERDICTS = ['approve', 'request-changes', 'comment'] as const
export const ReviewVerdict = literal(...REVIEW_VERDICTS)
export type ReviewVerdict = Infer<typeof ReviewVerdict>
export const isReviewVerdict = isOneOf(REVIEW_VERDICTS)

// Each type's own fields, shared by the request and the committed form. The request checks
// its text strictly; the committed form reads it as stored text.
const commentAdded = { type: literal('comment.added'), commentId: EventId, stopId: GuideId, target: CommentTarget, body: Body }
const commentEdited = { type: literal('comment.edited'), commentId: EventId, body: Body }
const commentDeleted = { type: literal('comment.deleted'), commentId: EventId }
/** The latest answer replaces earlier ones: a chosen option (or null) and a note; null and an empty note clear it. */
const answerSet = { type: literal('answer.set'), stopId: GuideId, questionId: GuideId, optionId: nullOr(GuideId), body: OptionalBody }
/** Null clears the stop's verdict. */
const verdictSet = { type: literal('verdict.set'), stopId: GuideId, verdict: nullOr(StopVerdict) }
/** Final: nothing changes after it. A second round is a new version. */
const reviewFinished = { type: literal('review.finished'), verdict: ReviewVerdict, summary: OptionalBody }

const requestEnvelope = { v: literal(EVENT_VERSION), id: EventId, name: optional(DisplayName) }
const committedEnvelope = { v: literal(EVENT_VERSION), id: EventId, name: optional(StoredDisplayName), at: Timestamp }

/** What the page sends: no time and no quote, which the server supplies. */
export const ReviewEventRequest = tagged('type', {
  'comment.added': struct({ ...requestEnvelope, ...commentAdded }),
  'comment.edited': struct({ ...requestEnvelope, ...commentEdited }),
  'comment.deleted': struct({ ...requestEnvelope, ...commentDeleted }),
  'answer.set': struct({ ...requestEnvelope, ...answerSet }),
  'verdict.set': struct({ ...requestEnvelope, ...verdictSet }),
  'review.finished': struct({ ...requestEnvelope, ...reviewFinished }),
})
export type ReviewEventRequest = Infer<typeof ReviewEventRequest>

/** A line comment as committed carries its quote; a stop comment never does. */
export const CommentAdded = refine(
  struct({ ...committedEnvelope, ...commentAdded, body: StoredBody, quote: optional(Quote) }),
  event => (event.target.kind === 'line') === (event.quote !== undefined)
    ? undefined
    : [{ path: ['quote'], message: 'Expected a quote on a line comment, and only there' }],
)

/** An event as the server committed it. */
export const ReviewEvent = tagged('type', {
  'comment.added': CommentAdded,
  'comment.edited': struct({ ...committedEnvelope, ...commentEdited, body: StoredBody }),
  'comment.deleted': struct({ ...committedEnvelope, ...commentDeleted }),
  'answer.set': struct({ ...committedEnvelope, ...answerSet, body: StoredOptionalBody }),
  'verdict.set': struct({ ...committedEnvelope, ...verdictSet }),
  'review.finished': struct({ ...committedEnvelope, ...reviewFinished, summary: StoredOptionalBody }),
})
export type ReviewEvent = Infer<typeof ReviewEvent>
export type ReviewEventType = ReviewEvent['type']

/** Decodes an untrusted committed event; unknown keys are refused. */
export const decodeReviewEvent = (input: unknown) => decode(ReviewEvent, input)

/** A committed event with its place in the round. */
export const CommittedEvent = struct({ seq: int(1, REVIEW_LIMITS.roundEvents), event: ReviewEvent })
export type CommittedEvent = Infer<typeof CommittedEvent>

// --- the round's current state, as POST /__redrop/review/state returns it ---

export const ProjectedComment = struct({
  commentId: EventId,
  stopId: GuideId,
  target: CommentTarget,
  quote: optional(Quote),
  body: StoredBody,
  name: optional(StoredDisplayName),
  createdAt: Timestamp,
  editedAt: nullOr(Timestamp),
})
export const ProjectedAnswer = struct({ stopId: GuideId, questionId: GuideId, optionId: nullOr(GuideId), body: StoredOptionalBody, name: optional(StoredDisplayName), at: Timestamp })
export const ProjectedVerdict = struct({ stopId: GuideId, verdict: StopVerdict, name: optional(StoredDisplayName), at: Timestamp })
export const ProjectedFinish = struct({ verdict: ReviewVerdict, summary: StoredOptionalBody, name: optional(StoredDisplayName), at: Timestamp })

/** Live comments, latest answers and verdicts, and the finish: no deleted or replaced text. */
export const ReviewProjection = struct({
  comments: array(ProjectedComment),
  answers: array(ProjectedAnswer),
  verdicts: array(ProjectedVerdict),
  finished: nullOr(ProjectedFinish),
})
export type ReviewProjection = Infer<typeof ReviewProjection>

/** open: takes responses; finished: final; superseded: a newer version replaced this round. */
export const RoundState = literal('open', 'finished', 'superseded')
export type RoundState = Infer<typeof RoundState>

export const StateResponse = struct({
  version: int(1),
  state: RoundState,
  lastSeq: int(0, REVIEW_LIMITS.roundEvents),
  review: ReviewProjection,
})
export type StateResponse = Infer<typeof StateResponse>

export const decodeStateResponse = (input: unknown) => decode(StateResponse, input)
export const decodeCommittedEvent = (input: unknown) => decode(CommittedEvent, input)

/** One line of the agent's stream (the response field of `redrop review wait --json`). */
export function eventLine(event: ReviewEvent): string {
  return JSON.stringify(event)
}
