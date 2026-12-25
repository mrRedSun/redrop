// What the reviewer asks for, checked against the guide and the current
// state, and turned into the request event to send. Commands are where the
// page's rules live (non-empty comments, nothing changes after finishing);
// the server checks the same rules again (internal/review) and is the one
// that decides.
import {
  EVENT_VERSION, type CommentTarget, type ReviewEventRequest, type ReviewVerdict, type StopVerdict,
} from '../contract/events.ts'
import { REVIEW_LIMITS } from '@redrop/design/review-limits'
import { codePoints } from '../contract/text.ts'
import { stopById, type ReviewModel } from '../guide/model.ts'
import type { ReviewState } from './state.ts'

export type ReviewCommand =
  | { readonly type: 'add-comment'; readonly stopId: string; readonly target: CommentTarget; readonly body: string }
  | { readonly type: 'edit-comment'; readonly commentId: string; readonly body: string }
  | { readonly type: 'delete-comment'; readonly commentId: string }
  | { readonly type: 'set-answer'; readonly stopId: string; readonly questionId: string; readonly optionId: string | null; readonly body: string }
  | { readonly type: 'set-verdict'; readonly stopId: string; readonly verdict: StopVerdict | null }
  | { readonly type: 'finish'; readonly verdict: ReviewVerdict; readonly summary: string }

export type CommandError =
  | 'finished'
  | 'empty'
  | 'too-long'
  | 'unknown-stop'
  | 'unknown-question'
  | 'unknown-option'
  | 'unknown-comment'
  | 'invalid-lines'
  | 'review-full'

export const COMMAND_ERROR_MESSAGES: Readonly<Record<CommandError, string>> = {
  'finished': 'The review is finished and can no longer change.',
  'empty': 'Write something first.',
  'too-long': `Keep it under ${REVIEW_LIMITS.responseChars.toLocaleString('en-US')} characters.`,
  'unknown-stop': 'That stop is not in this guide.',
  'unknown-question': 'That question is not in this stop.',
  'unknown-option': 'That option is not one of this question\'s.',
  'unknown-comment': 'That comment no longer exists.',
  'invalid-lines': `Choose between 1 and ${REVIEW_LIMITS.commentLines} lines.`,
  'review-full': `This review has ${REVIEW_LIMITS.liveComments} comments, the most it takes; edit or delete one.`,
}

/** The request event to send, nothing (the command changes nothing), or why it was refused. */
export type CommandResult =
  | { readonly ok: true; readonly event: ReviewEventRequest | null }
  | { readonly ok: false; readonly error: CommandError }

/** Where events get their ids; tests pass fixed ones. Times come from the server. */
export interface EventEnvironment {
  readonly newId: () => string
  /** Display time for a sent event until the server's time arrives. */
  readonly now: () => string
}

const refuse = (error: CommandError): CommandResult => ({ ok: false, error })
const emit = (event: ReviewEventRequest | null): CommandResult => ({ ok: true, event })

function checkBody(body: string, allowEmpty: boolean): CommandError | null {
  if (!allowEmpty && body === '') return 'empty'
  return codePoints(body) > REVIEW_LIMITS.responseChars ? 'too-long' : null
}

function checkTarget(target: CommentTarget): CommandError | null {
  if (target.kind === 'stop') return null
  const valid = Number.isSafeInteger(target.start) && Number.isSafeInteger(target.end) &&
    target.start >= 1 && target.end >= target.start && target.end - target.start < REVIEW_LIMITS.commentLines
  return valid ? null : 'invalid-lines'
}

export function commandToEvent(review: ReviewModel, state: ReviewState, command: ReviewCommand, env: EventEnvironment): CommandResult {
  if (state.finished) return refuse('finished')
  const head = { v: EVENT_VERSION, id: env.newId() } as const
  switch (command.type) {
    case 'add-comment': {
      const body = command.body.trim()
      const problem = (stopById(review, command.stopId) ? null : 'unknown-stop') ?? checkBody(body, false) ?? checkTarget(command.target)
      if (problem) return refuse(problem)
      if (state.comments.size >= REVIEW_LIMITS.liveComments) return refuse('review-full')
      return emit({ ...head, type: 'comment.added', commentId: env.newId(), stopId: command.stopId, target: command.target, body })
    }
    case 'edit-comment': {
      const body = command.body.trim()
      const comment = state.comments.get(command.commentId)
      if (!comment) return refuse('unknown-comment')
      const problem = checkBody(body, false)
      if (problem) return refuse(problem)
      return emit(body === comment.body ? null : { ...head, type: 'comment.edited', commentId: command.commentId, body })
    }
    case 'delete-comment':
      if (!state.comments.has(command.commentId)) return refuse('unknown-comment')
      return emit({ ...head, type: 'comment.deleted', commentId: command.commentId })
    case 'set-answer': {
      const stop = stopById(review, command.stopId)
      if (!stop) return refuse('unknown-stop')
      const question = stop.stop.questions.find(candidate => candidate.id === command.questionId)
      if (!question) return refuse('unknown-question')
      if (command.optionId !== null && !question.options.some(option => option.id === command.optionId)) return refuse('unknown-option')
      const body = command.body.trim()
      const problem = checkBody(body, true)
      if (problem) return refuse(problem)
      const current = state.answers.get(command.questionId)
      const unchanged = body === (current?.body ?? '') && command.optionId === (current?.optionId ?? null)
      return emit(unchanged ? null : { ...head, type: 'answer.set', stopId: command.stopId, questionId: command.questionId, optionId: command.optionId, body })
    }
    case 'set-verdict': {
      if (!stopById(review, command.stopId)) return refuse('unknown-stop')
      const current = state.verdicts.get(command.stopId) ?? null
      return emit(command.verdict === current ? null : { ...head, type: 'verdict.set', stopId: command.stopId, verdict: command.verdict })
    }
    case 'finish': {
      const summary = command.summary.trim()
      const problem = checkBody(summary, true)
      if (problem) return refuse(problem)
      return emit({ ...head, type: 'review.finished', verdict: command.verdict, summary })
    }
  }
}
