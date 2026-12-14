// What a reviewer produces, as an append-only stream of events, version 1
// (docs/DESIGN.md "Review guides"). The agent reads the stream one JSON
// object per line; the page rebuilds its state by folding the same events.
// Every event has a unique id, so a retried append is idempotent.
import { Schema } from 'effect'
import { REVIEW_LIMITS } from './limits.ts'
import { GuideId, Line, Path, Side, Timestamp } from './guide.ts'

export const EVENT_VERSION = 1 as const

export const EventId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{8,64}$/, {
  message: 'Expected an id of 8 to 64 letters, digits, dashes or underscores',
}))

const Body = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(REVIEW_LIMITS.responseChars))
const OptionalBody = Schema.String.check(Schema.isMaxLength(REVIEW_LIMITS.responseChars))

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

export const StopVerdict = Schema.Literals(['looks-good', 'needs-changes', 'question'])
export type StopVerdict = typeof StopVerdict.Type
export const STOP_VERDICTS: readonly StopVerdict[] = StopVerdict.literals
export const isStopVerdict = Schema.is(StopVerdict)

export const ReviewVerdict = Schema.Literals(['approve', 'request-changes', 'comment'])
export type ReviewVerdict = typeof ReviewVerdict.Type
export const REVIEW_VERDICTS: readonly ReviewVerdict[] = ReviewVerdict.literals
export const isReviewVerdict = Schema.is(ReviewVerdict)

const envelope = <T extends string>(type: T) => ({
  v: Schema.Literal(EVENT_VERSION),
  type: Schema.Literal(type),
  id: EventId,
  at: Timestamp,
})

export const StopViewed = Schema.Struct({ ...envelope('stop.viewed'), stopId: GuideId })

export const CommentAdded = Schema.Struct({
  ...envelope('comment.added'),
  commentId: EventId,
  /** The stop the comment was written in. */
  stopId: GuideId,
  target: CommentTarget,
  body: Body,
})

export const CommentEdited = Schema.Struct({ ...envelope('comment.edited'), commentId: EventId, body: Body })

export const CommentDeleted = Schema.Struct({ ...envelope('comment.deleted'), commentId: EventId })

/** The latest answer replaces earlier ones; only a null option with an empty body clears it. */
export const AnswerSet = Schema.Struct({ ...envelope('answer.set'), stopId: GuideId, questionId: GuideId, optionId: Schema.NullOr(GuideId), body: OptionalBody })

/** Null clears the stop's verdict. */
export const VerdictSet = Schema.Struct({ ...envelope('verdict.set'), stopId: GuideId, verdict: Schema.NullOr(StopVerdict) })

export const ReviewFinished = Schema.Struct({ ...envelope('review.finished'), verdict: ReviewVerdict, summary: OptionalBody })

/** The review is open for changes again after review.finished. */
export const ReviewReopened = Schema.Struct({ ...envelope('review.reopened') })

export const ReviewEvent = Schema.Union([
  StopViewed, CommentAdded, CommentEdited, CommentDeleted, AnswerSet, VerdictSet, ReviewFinished, ReviewReopened,
])
export type ReviewEvent = typeof ReviewEvent.Type
export type ReviewEventType = ReviewEvent['type']

/** Decodes untrusted stored or received events; unknown keys are refused. */
export const decodeReviewEvents = Schema.decodeUnknownResult(Schema.Array(ReviewEvent), { onExcessProperty: 'error' })

/** One line of the agent's stream. */
export function eventLine(event: ReviewEvent): string {
  return JSON.stringify(event)
}
