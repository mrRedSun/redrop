import {
  ArrowUpRightIcon,
  CheckIcon,
  CircleHelpIcon,
  CircleXIcon,
  LayoutListIcon,
  MessageSquareIcon,
} from 'lucide-react'
import { STOP_VERDICT_LABELS } from '../../guide/labels.ts'
import { useReviewModel, useSessionSnapshot } from '../../hooks/review-context.ts'
import type { Tour } from '../../hooks/use-tour.ts'
import { OVERVIEW } from '../../navigation/navigation.ts'
import { optionLabel, stopProgress } from '../../responses/selectors.ts'

const marks = { 'looks-good': CheckIcon, 'needs-changes': CircleXIcon, question: CircleHelpIcon }

/** The overview shows the decisions. In a stop, keep the same order but just show titles. */
export function StopList({ tour }: { readonly tour: Tour }) {
  const review = useReviewModel()
  const { state } = useSessionSnapshot()
  const current = tour.view.kind === 'stop' ? tour.view.index : -1
  const compact = current !== -1
  return (
    <nav aria-label="Stops" className={compact ? 'rail-list' : 'decision-list'}>
      {compact && (
        <button onClick={() => tour.goTo(OVERVIEW)} className="flex items-center gap-2 text-sm font-semibold">
          <LayoutListIcon aria-hidden className="size-4" />
          Overview
        </button>
      )}
      <ol>
        {review.stops.map((resolved) => {
          const { stop, index } = resolved
          const { verdict, comments, answered, questions } = stopProgress(state, resolved)
          const Mark = verdict && marks[verdict]
          return (
            <li key={stop.id}>
              <button
                aria-current={current === index ? 'step' : undefined}
                onClick={() => tour.goTo({ kind: 'stop', index })}
              >
                <span className="stop-number" data-choice={verdict}>
                  {Mark && verdict ? (
                    <>
                      <Mark className="check size-5" aria-hidden />
                      <span className="sr-only">{STOP_VERDICT_LABELS[verdict]}</span>
                    </>
                  ) : (
                    index + 1
                  )}
                </span>
                <span className="min-w-0 grow">
                  <span
                    className={
                      compact
                        ? 'grid max-[64rem]:flex max-[64rem]:flex-wrap items-center gap-x-3 gap-y-1'
                        : 'flex flex-wrap items-center gap-x-3 gap-y-1'
                    }
                  >
                    <span className="stop-title">{stop.title}</span>
                    <span className={compact ? 'text-xs text-muted-foreground' : 'text-sm text-muted-foreground'}>
                      {resolved.minutes} min
                    </span>
                    {comments > 0 && (
                      <span className={compact ? 'flex items-center gap-1 text-xs' : 'flex items-center gap-1 text-sm'}>
                        <MessageSquareIcon className="size-4" aria-label="Comments" />
                        {comments}
                      </span>
                    )}
                    {answered > 0 && (
                      <span className={compact ? 'text-xs text-addition' : 'text-sm text-addition'}>
                        {answered}/{questions} answered
                      </span>
                    )}
                  </span>
                  {!compact &&
                    (questions ? (
                      stop.questions.map((q) => {
                        const answer = state.answers.get(q.id)
                        const label = optionLabel(q, answer ? answer.optionId : q.recommended)
                        return (
                          <span key={q.id} className="decision-text">
                            {q.text}
                            {label && (
                              <span className="mt-1 block text-sm font-medium text-link">
                                {answer ? 'Your choice' : 'Suggested'}: {label}
                              </span>
                            )}
                          </span>
                        )
                      })
                    ) : (
                      <span className="decision-text">{stop.headline}</span>
                    ))}
                </span>
                {!compact && <ArrowUpRightIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />}
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
