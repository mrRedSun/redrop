import { CircleCheckBigIcon, RotateCcwIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { REVIEW_VERDICT_LABELS, formatTimestamp } from '../../guide/labels.ts'
import { useCommand } from '../../hooks/use-command.ts'
import { useReviewEnvironment, useSessionSnapshot } from '../../hooks/review-context.ts'

/** Shown once the review is finished: the page is read-only from here. */
export function FinishedBanner() {
  const { demo } = useReviewEnvironment()
  const { finished } = useSessionSnapshot().state
  const run = useCommand()
  if (!finished) return null
  return (
    <section aria-labelledby="finished-title" className="grid gap-2 rounded-lg border bg-card p-4 shadow-xs">
      <div className="flex flex-wrap items-center gap-2">
        <CircleCheckBigIcon aria-hidden className="size-5 text-addition" />
        <h2 id="finished-title" className="font-semibold">Review submitted: {REVIEW_VERDICT_LABELS[finished.verdict]}</h2>
        <time dateTime={finished.at} className="text-xs text-muted-foreground">{formatTimestamp(finished.at)}</time>
      </div>
      {finished.summary ? (
        <p className="whitespace-pre-wrap break-words text-sm">{finished.summary}</p>
      ) : (
        <p className="text-sm text-muted-foreground">No summary.</p>
      )}
      <p className="text-xs text-muted-foreground">Comments and answers can no longer change.</p>
      {demo && (
        <Button variant="outline" size="sm" className="justify-self-start" onClick={() => run({ type: 'reopen' })}>
          <RotateCcwIcon aria-hidden /> Reopen (demo)
        </Button>
      )}
    </section>
  )
}
