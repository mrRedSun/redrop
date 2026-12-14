import { CheckIcon, CircleCheckIcon, CircleHelpIcon, CircleXIcon, HomeIcon, MessageSquareIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ATTENTION_SHORT, STOP_VERDICT_LABELS } from '../../guide/labels.ts'
import { useReviewModel, useSessionSnapshot } from '../../hooks/review-context.ts'
import type { Tour } from '../../hooks/use-tour.ts'
import { OVERVIEW } from '../../navigation/navigation.ts'
import { stopProgress, type StopProgress } from '../../responses/selectors.ts'
import { ATTENTION_ICONS } from '../stop/attention-icons.ts'

const VERDICT_MARKS = {
  'looks-good': { Icon: CircleCheckIcon, tone: 'text-addition' },
  'needs-changes': { Icon: CircleXIcon, tone: 'text-deletion' },
  'question': { Icon: CircleHelpIcon, tone: 'text-link' },
} as const

function ProgressMarks({ progress }: { readonly progress: StopProgress }) {
  const verdict = progress.verdict ? VERDICT_MARKS[progress.verdict] : null
  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      {verdict && (
        <span className={cn('flex items-center gap-1', verdict.tone)}>
          <verdict.Icon aria-hidden className="size-3.5" />
          <span className="sr-only">{STOP_VERDICT_LABELS[progress.verdict!]}</span>
        </span>
      )}
      {progress.comments > 0 && (
        <span className="flex items-center gap-0.5">
          <MessageSquareIcon aria-hidden className="size-3.5" />
          {progress.comments}
          <span className="sr-only">{progress.comments === 1 ? 'comment' : 'comments'}</span>
        </span>
      )}
      {progress.questions > 0 && (
        <span>
          {progress.answered}/{progress.questions}
          <span className="sr-only"> questions answered</span>
        </span>
      )}
    </span>
  )
}

/** The tour's stops with what the reviewer has done in each. */
export function StopList({ tour }: { readonly tour: Tour }) {
  const review = useReviewModel()
  const { state } = useSessionSnapshot()
  const current = tour.view.kind === 'stop' ? tour.view.index : -1

  return (
    <nav aria-label="Stops">
      <ol className="grid gap-0.5">
        <li>
          <button
            type="button"
            aria-current={tour.view.kind === 'overview' ? 'page' : undefined}
            onClick={() => tour.goTo(OVERVIEW)}
            className="rd-focus flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-accent aria-[current=page]:bg-accent aria-[current=page]:font-medium"
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full border bg-background">
              <HomeIcon aria-hidden className="size-3.5" />
            </span>
            Overview
          </button>
        </li>
        {review.stops.map(resolved => {
          const progress = stopProgress(state, resolved)
          const attention = resolved.stop.attention
          const AttentionIcon = attention ? ATTENTION_ICONS[attention.kind] : null
          return (
            <li key={resolved.stop.id}>
              <button
                type="button"
                aria-current={current === resolved.index ? 'page' : undefined}
                onClick={() => tour.goTo({ kind: 'stop', index: resolved.index })}
                className="rd-focus flex w-full items-start gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-accent aria-[current=page]:bg-accent"
              >
                <span
                  className={cn(
                    'flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums',
                    progress.viewed ? 'border-primary bg-primary text-primary-foreground' : 'bg-background',
                  )}
                >
                  {progress.viewed ? <CheckIcon aria-hidden className="size-3.5" /> : resolved.index + 1}
                  <span className="sr-only">{progress.viewed ? `Stop ${resolved.index + 1}, seen` : `Stop ${resolved.index + 1}, not seen`}</span>
                </span>
                <span className="grid min-w-0 flex-1 gap-1">
                  <span className={cn('leading-5', current === resolved.index && 'font-medium')}>{resolved.stop.title}</span>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {attention && AttentionIcon && (
                      <span className="flex items-center gap-1 text-xs text-warning">
                        <AttentionIcon aria-hidden className="size-3.5" />
                        {ATTENTION_SHORT[attention.kind]}
                      </span>
                    )}
                    <ProgressMarks progress={progress} />
                  </span>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
