// The reviewer's state: a pure fold over the event stream. The reducer is
// total: an event that no longer applies (an edit of a deleted comment, a
// change after the review was finished) leaves the state unchanged, so any
// stored stream replays to the same state.
import type { CommentTarget, ReviewEvent, ReviewVerdict, StopVerdict } from '../contract/events.ts'

export interface ReviewComment {
  readonly id: string
  readonly stopId: string
  readonly target: CommentTarget
  readonly body: string
  readonly createdAt: string
  readonly editedAt: string | null
}

export interface ReviewAnswer {
  readonly stopId: string
  readonly questionId: string
  readonly optionId: string | null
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

function withEntry<K, V>(map: ReadonlyMap<K, V>, key: K, value: V | null): ReadonlyMap<K, V> {
  const next = new Map(map)
  if (value === null) next.delete(key)
  else next.set(key, value)
  return next
}

export function applyEvent(state: ReviewState, event: ReviewEvent): ReviewState {
  if (event.type === 'stop.viewed') {
    // Viewing is a fact about the reviewer, recorded even on a finished review.
    return state.viewed.has(event.stopId) ? state : { ...state, viewed: new Set([...state.viewed, event.stopId]) }
  }
  if (event.type === 'review.reopened') return state.finished ? { ...state, finished: null } : state
  if (state.finished) return state
  switch (event.type) {
    case 'comment.added': {
      if (state.comments.has(event.commentId)) return state
      const comment: ReviewComment = {
        id: event.commentId, stopId: event.stopId, target: event.target, body: event.body, createdAt: event.at, editedAt: null,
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
      const { stopId, questionId, optionId, body, at } = event
      const answer = optionId === null && body === '' ? null : { stopId, questionId, optionId, body, at }
      return { ...state, answers: withEntry(state.answers, event.questionId, answer) }
    }
    case 'verdict.set':
      return { ...state, verdicts: withEntry(state.verdicts, event.stopId, event.verdict) }
    case 'review.finished':
      return { ...state, finished: { verdict: event.verdict, summary: event.summary, at: event.at } }
  }
}

export function foldEvents(events: readonly ReviewEvent[], initial: ReviewState = emptyReviewState): ReviewState {
  return events.reduce(applyEvent, initial)
}
