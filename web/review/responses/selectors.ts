// Read-only views of the reviewer's state for the page: threads by line,
// progress per stop, and what is still open when finishing.
import { anchorKey } from '../guide/anchors.ts'
import type { ResolvedStop, ReviewModel } from '../guide/model.ts'
import type { Question } from '../contract/guide.ts'
import type { StopVerdict } from '../contract/events.ts'
import type { ReviewComment, ReviewState } from './state.ts'

const threadIndex = new WeakMap<ReviewState['comments'], ReadonlyMap<string, readonly ReviewComment[]>>()

/** Line comments by the anchor key of their last line, where their thread is shown. */
export function lineThreads(state: ReviewState): ReadonlyMap<string, readonly ReviewComment[]> {
  const cached = threadIndex.get(state.comments)
  if (cached) return cached
  const index = new Map<string, ReviewComment[]>()
  for (const comment of state.comments.values()) {
    if (comment.target.kind !== 'line') continue
    const key = anchorKey(comment.target.path, comment.target.side, comment.target.end)
    index.set(key, [...(index.get(key) ?? []), comment])
  }
  threadIndex.set(state.comments, index)
  return index
}

/** Comments on the stop as a whole. */
export function stopComments(state: ReviewState, stopId: string): readonly ReviewComment[] {
  return [...state.comments.values()].filter(comment => comment.stopId === stopId && comment.target.kind === 'stop')
}

export interface StopProgress {
  readonly viewed: boolean
  readonly verdict: StopVerdict | null
  /** Every comment written in the stop, on lines or on the stop. */
  readonly comments: number
  readonly answered: number
  readonly questions: number
}

export function stopProgress(state: ReviewState, resolved: ResolvedStop): StopProgress {
  const id = resolved.stop.id
  let comments = 0
  for (const comment of state.comments.values()) if (comment.stopId === id) comments++
  return {
    viewed: state.viewed.has(id),
    verdict: state.verdicts.get(id) ?? null,
    comments,
    answered: resolved.stop.questions.filter(question => state.answers.has(question.id)).length,
    questions: resolved.stop.questions.length,
  }
}

export function optionLabel(question: Question, optionId: string | null): string | undefined {
  return question.options.find(option => option.id === optionId)?.label
}

export interface OpenItems {
  readonly unvisited: readonly ResolvedStop[]
  readonly unanswered: readonly { readonly stop: ResolvedStop; readonly questionId: string; readonly text: string }[]
  readonly withoutVerdict: readonly ResolvedStop[]
}

/** What the reviewer has not done yet. Finishing does not require any of it. */
export function openItems(review: ReviewModel, state: ReviewState): OpenItems {
  return {
    unvisited: review.stops.filter(stop => !state.viewed.has(stop.stop.id)),
    unanswered: review.stops.flatMap(stop => stop.stop.questions
      .filter(question => !state.answers.has(question.id))
      .map(question => ({ stop, questionId: question.id, text: question.text }))),
    withoutVerdict: review.stops.filter(stop => !state.verdicts.has(stop.stop.id)),
  }
}

export interface ReviewTally {
  readonly viewed: number
  readonly comments: number
  readonly answered: number
  readonly questions: number
}

export function reviewTally(review: ReviewModel, state: ReviewState): ReviewTally {
  const questions = review.stops.reduce((sum, stop) => sum + stop.stop.questions.length, 0)
  return {
    viewed: review.stops.filter(stop => state.viewed.has(stop.stop.id)).length,
    comments: state.comments.size,
    answered: state.answers.size,
    questions,
  }
}
