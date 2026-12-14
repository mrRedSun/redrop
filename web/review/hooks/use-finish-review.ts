import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { ReviewVerdict } from '../contract/events.ts'
import { useCommand } from './use-command.ts'
import { useDraft, useDrafts } from './use-drafts.ts'
import { useReviewModel, useSessionSnapshot } from './review-context.ts'
import type { Tour } from './use-tour.ts'
import { OVERVIEW } from '../navigation/navigation.ts'
import { openItems, optionLabel } from '../responses/selectors.ts'
import { unsavedCount } from '../responses/session.ts'

export interface FinishDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly tour: Tour
}

export function useFinishReview({ open, onOpenChange, tour }: FinishDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    if (open) ref.current?.showModal()
    else ref.current?.close()
  }, [open])
  const review = useReviewModel()
  const snapshot = useSessionSnapshot()
  const { state } = snapshot
  const run = useCommand()
  const { entries, set } = useDrafts()
  const drafts = [...entries].filter(([, draft]) => draft.command)
  const { draft, write } = useDraft('summary')
  const summary = draft?.text ?? ''
  const [verdict, setVerdict] = useState<ReviewVerdict | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { unanswered, withoutVerdict } = openItems(review, state)
  const choices = review.stops.flatMap(({ stop, index }) => stop.questions.flatMap(question => {
    const optionId = state.answers.get(question.id)?.optionId
    const label = optionId && optionLabel(question, optionId)
    return label ? [{ index, title: stop.questions.length === 1 ? stop.title : question.text, id: question.id, label }] : []
  }))
  const flags = review.stops.filter(({ stop }) => {
    const choice = state.verdicts.get(stop.id)
    return choice === 'needs-changes' || choice === 'question'
  })
  const remaining = unanswered.length + withoutVerdict.length
  const waiting = unsavedCount(snapshot) > 0
  const blocked = !verdict || drafts.length > 0 || waiting || !!state.finished
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (blocked || !verdict) return
    const problem = run({ type: 'finish', verdict, summary })
    setError(problem)
    if (problem) return
    write(null)
    onOpenChange(false)
    tour.goTo(OVERVIEW, 'tour-heading')
  }
  const jump = (index: number, focusId: string) => {
    onOpenChange(false)
    tour.goTo({ kind: 'stop', index }, focusId)
  }
  function sendDraft(key: string) {
    const command = entries.get(key)?.command
    if (!command) return
    const problem = run(command)
    setError(problem)
    if (!problem) set(key, null)
  }
  function resetChoice() {
    setVerdict(null)
    setError(null)
  }
  return {
    ref,
    resetChoice,
    submit,
    drafts,
    sendDraft,
    discard: (key: string) => set(key, null),
    remaining,
    flags,
    choices,
    unanswered,
    withoutVerdict,
    jump,
    verdicts: state.verdicts,
    verdict,
    setVerdict,
    summary,
    setSummary: (text: string) => write(text ? { text, label: 'Summary' } : null),
    error,
    blocked,
    waiting,
  }
}
