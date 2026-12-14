import { CheckIcon, RotateCcwIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { REVIEW_VERDICT_LABELS, formatTimestamp } from '../../guide/labels.ts'
import { useCommand } from '../../hooks/use-command.ts'
import { useReviewEnvironment, useSessionSnapshot } from '../../hooks/review-context.ts'

export function FinishedBanner() {
  const { demo, review } = useReviewEnvironment()
  const {
    state: { finished },
    events,
    saved,
    save,
  } = useSessionSnapshot()
  const run = useCommand()
  if (!finished) return null
  // A local finish locks the commands immediately. Celebrate only once the outbox confirms it.
  const pending = events.findLastIndex((event) => event.type === 'review.finished') >= saved
  return (
    <section className="grid gap-4" aria-live="polite">
      {!pending && (
        <span className="seal check">
          <CheckIcon aria-hidden className="size-9" />
        </span>
      )}
      <h1 id="tour-heading" tabIndex={-1} className="headline">
        {pending ? (save === 'failed' ? 'Review not saved' : 'Submitting…') : 'Review complete'}
      </h1>
      <p>
        {review.guide.title} · <strong>{REVIEW_VERDICT_LABELS[finished.verdict]}</strong>
      </p>
      {finished.summary && <p className="max-h-56 overflow-auto whitespace-pre-wrap">{finished.summary}</p>}
      {!pending && (
        <time className="text-sm text-muted-foreground" dateTime={finished.at}>
          {formatTimestamp(finished.at)}
        </time>
      )}
      {!pending && demo && (
        <Button variant="outline" className="justify-self-start" onClick={() => run({ type: 'reopen' })}>
          <RotateCcwIcon aria-hidden /> Reopen demo
        </Button>
      )}
    </section>
  )
}
