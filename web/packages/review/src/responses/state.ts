// The reviewer's state. The server is the record: the page starts from the
// round's projection (POST /__redrop/review/state) and folds the committed
// events the server acknowledges. Events the page has sent but the server
// has not acknowledged fold on top for display only (see session.ts).
// `viewed` is the tab's own navigation and is never sent.
import type {
  CommentTarget, Quote, ReviewEventRequest, ReviewProjection, ReviewVerdict, StopVerdict,
} from '../contract/events.ts'

export interface ReviewComment {
  readonly id: string
  readonly stopId: string
  readonly target: CommentTarget
  /** The code the server quoted for a line comment; null for a stop comment or before it is acknowledged. */
  readonly quote: Quote | null
  readonly body: string
  readonly createdAt: string
  readonly editedAt: string | null
}

export interface ReviewAnswer {
  readonly stopId: string
  readonly questionId: string
  /** The chosen option, or null for a note only. */
  readonly optionId: string | null
  /** The note; may be empty when an option is chosen. */
  readonly body: string
  readonly at: string
}

export interface ReviewFinish {
  readonly verdict: ReviewVerdict
  readonly summary: string
  readonly at: string
}

export interface ReviewState {
  /** In the order they were written. */
  readonly comments: ReadonlyMap<string, ReviewComment>
  /** Non-empty answers by question id. */
  readonly answers: ReadonlyMap<string, ReviewAnswer>
  readonly verdicts: ReadonlyMap<string, StopVerdict>
  /** Stops this tab has opened: never sent, never approval. */
  readonly viewed: ReadonlySet<string>
  readonly finished: ReviewFinish | null
}

export const emptyReviewState: ReviewState = {
  comments: new Map(),
  answers: new Map(),
  verdicts: new Map(),
  viewed: new Set(),
  finished: null,
}

/** The state a projection describes. */
export function stateFromProjection(projection: ReviewProjection, viewed: ReadonlySet<string> = new Set()): ReviewState {
  return {
    comments: new Map(projection.comments.map(comment => [comment.commentId, {
      id: comment.commentId, stopId: comment.stopId, target: comment.target, quote: comment.quote ?? null,
      body: comment.body, createdAt: comment.createdAt, editedAt: comment.editedAt,
    }])),
    answers: new Map(projection.answers.map(answer => [answer.questionId, { stopId: answer.stopId, questionId: answer.questionId, optionId: answer.optionId, body: answer.body, at: answer.at }])),
    verdicts: new Map(projection.verdicts.map(verdict => [verdict.stopId, verdict.verdict])),
    viewed,
    finished: projection.finished && { verdict: projection.finished.verdict, summary: projection.finished.summary, at: projection.finished.at },
  }
}

/** An event to fold: committed (with the server's time and quote) or pending (with a local time). */
export type FoldableEvent = ReviewEventRequest & { readonly at: string; readonly quote?: Quote }

function withEntry<K, V>(map: ReadonlyMap<K, V>, key: K, value: V | null): ReadonlyMap<K, V> {
  const next = new Map(map)
  if (value === null) next.delete(key)
  else next.set(key, value)
  return next
}

/** Fold one event. Total: an event that no longer applies leaves the state unchanged. */
export function applyEvent(state: ReviewState, event: FoldableEvent): ReviewState {
  if (state.finished) return state
  switch (event.type) {
    case 'comment.added': {
      if (state.comments.has(event.commentId)) return state
      const comment: ReviewComment = {
        id: event.commentId, stopId: event.stopId, target: event.target, quote: event.quote ?? null, body: event.body, createdAt: event.at, editedAt: null,
      }
      return { ...state, comments: withEntry(state.comments, event.commentId, comment) }
    }
    case 'comment.edited': {
      const comment = state.comments.get(event.commentId)
      if (!comment) return state
      return { ...state, comments: withEntry(state.comments, event.commentId, { ...comment, body: event.body, editedAt: event.at }) }
    }
    case 'comment.deleted':
      return state.comments.has(event.commentId) ? { ...state, comments: withEntry(state.comments, event.commentId, null) } : state
    case 'answer.set': {
      const answer = event.optionId === null && event.body === ''
        ? null
        : { stopId: event.stopId, questionId: event.questionId, optionId: event.optionId, body: event.body, at: event.at }
      return { ...state, answers: withEntry(state.answers, event.questionId, answer) }
    }
    case 'verdict.set':
      return { ...state, verdicts: withEntry(state.verdicts, event.stopId, event.verdict) }
    case 'review.finished':
      return { ...state, finished: { verdict: event.verdict, summary: event.summary, at: event.at } }
  }
}

export function foldEvents(events: readonly FoldableEvent[], initial: ReviewState = emptyReviewState): ReviewState {
  return events.reduce(applyEvent, initial)
}
