// What the reviewer asks for, checked against the guide and the current
// state, and turned into the event to append. Commands are where rules live
// (non-empty comments, nothing changes after finishing); the reducer only
// folds events that passed them.
import {
  EVENT_VERSION, type CommentTarget, type ReviewEvent, type ReviewVerdict, type StopVerdict,
} from '../contract/events.ts'
import { REVIEW_LIMITS } from '../contract/limits.ts'
import { stopById, type ReviewModel } from '../guide/model.ts'
import type { ReviewState } from './state.ts'

export type ReviewCommand =
  | { readonly type: 'view-stop'; readonly stopId: string }
  | { readonly type: 'add-comment'; readonly stopId: string; readonly target: CommentTarget; readonly body: string }
  | { readonly type: 'edit-comment'; readonly commentId: string; readonly body: string }
  | { readonly type: 'delete-comment'; readonly commentId: string }
  | { readonly type: 'set-answer'; readonly stopId: string; readonly questionId: string; readonly optionId: string | null; readonly body: string }
  | { readonly type: 'set-verdict'; readonly stopId: string; readonly verdict: StopVerdict | null }
  | { readonly type: 'finish'; readonly verdict: ReviewVerdict; readonly summary: string }
  | { readonly type: 'reopen' }

export type CommandError =
  | 'finished'
  | 'not-finished'
  | 'empty'
  | 'too-long'
  | 'unknown-stop'
  | 'unknown-question'
  | 'unknown-option'
  | 'unknown-comment'
  | 'invalid-lines'

export const COMMAND_ERROR_MESSAGES: Readonly<Record<CommandError, string>> = {
  'finished': 'The review is finished and can no longer change.',
  'not-finished': 'The review is not finished.',
  'empty': 'Write something first.',
  'too-long': `Keep it under ${REVIEW_LIMITS.responseChars.toLocaleString('en-US')} characters.`,
  'unknown-stop': 'That stop is not in this guide.',
  'unknown-question': 'That question is not in this stop.',
  'unknown-option': 'That option is not in this question.',
  'unknown-comment': 'That comment no longer exists.',
  'invalid-lines': `Choose between 1 and ${REVIEW_LIMITS.commentLines} lines.`,
}

/** The event to append, nothing (the command changes nothing), or why it was refused. */
export type CommandResult =
  | { readonly ok: true; readonly event: ReviewEvent | null }
  | { readonly ok: false; readonly error: CommandError }

/** Where events get their ids and times; tests pass fixed ones. */
export interface EventEnvironment {
  readonly newId: () => string
  readonly now: () => string
}

const refuse = (error: CommandError): CommandResult => ({ ok: false, error })
const emit = (event: ReviewEvent | null): CommandResult => ({ ok: true, event })

function checkBody(body: string, allowEmpty: boolean): CommandError | null {
  if (!allowEmpty && body === '') return 'empty'
  return body.length > REVIEW_LIMITS.responseChars ? 'too-long' : null
}

function checkTarget(target: CommentTarget): CommandError | null {
  if (target.kind === 'stop') return null
  const valid = Number.isSafeInteger(target.start) && Number.isSafeInteger(target.end) &&
    target.start >= 1 && target.end >= target.start && target.end - target.start < REVIEW_LIMITS.commentLines
  return valid ? null : 'invalid-lines'
}

export function commandToEvent(review: ReviewModel, state: ReviewState, command: ReviewCommand, env: EventEnvironment): CommandResult {
  const head = <T extends ReviewEvent['type']>(type: T) => ({ v: EVENT_VERSION, type, id: env.newId(), at: env.now() })
  if (command.type === 'view-stop') {
    if (!stopById(review, command.stopId)) return refuse('unknown-stop')
    return emit(state.viewed.has(command.stopId) ? null : { ...head('stop.viewed'), stopId: command.stopId })
  }
  if (command.type === 'reopen') return state.finished ? emit(head('review.reopened')) : refuse('not-finished')
  if (state.finished) return refuse('finished')
  switch (command.type) {
    case 'add-comment': {
      const body = command.body.trim()
      const problem = (stopById(review, command.stopId) ? null : 'unknown-stop') ?? checkBody(body, false) ?? checkTarget(command.target)
      if (problem) return refuse(problem)
      return emit({ ...head('comment.added'), commentId: env.newId(), stopId: command.stopId, target: command.target, body })
    }
    case 'edit-comment': {
      const body = command.body.trim()
      const comment = state.comments.get(command.commentId)
      if (!comment) return refuse('unknown-comment')
      const problem = checkBody(body, false)
      if (problem) return refuse(problem)
      return emit(body === comment.body ? null : { ...head('comment.edited'), commentId: command.commentId, body })
    }
    case 'delete-comment':
      if (!state.comments.has(command.commentId)) return refuse('unknown-comment')
      return emit({ ...head('comment.deleted'), commentId: command.commentId })
    case 'set-answer': {
      const stop = stopById(review, command.stopId)
      if (!stop) return refuse('unknown-stop')
      const { stopId, questionId, optionId } = command
      const question = stop.stop.questions.find(q => q.id === questionId)
      if (!question) return refuse('unknown-question')
      if (optionId !== null && !question.options.some(option => option.id === optionId)) return refuse('unknown-option')
      const body = command.body.trim()
      const problem = checkBody(body, true)
      if (problem) return refuse(problem)
      const current = state.answers.get(questionId)
      if (body === (current?.body ?? '') && optionId === (current?.optionId ?? null)) return emit(null)
      return emit({ ...head('answer.set'), stopId, questionId, optionId, body })
    }
    case 'set-verdict': {
      if (!stopById(review, command.stopId)) return refuse('unknown-stop')
      const current = state.verdicts.get(command.stopId) ?? null
      return emit(command.verdict === current ? null : { ...head('verdict.set'), stopId: command.stopId, verdict: command.verdict })
    }
    case 'finish': {
      const summary = command.summary.trim()
      const problem = checkBody(summary, true)
      if (problem) return refuse(problem)
      return emit({ ...head('review.finished'), verdict: command.verdict, summary })
    }
  }
}
