import { CircleCheckBigIcon } from 'lucide-react'
import { REVIEW_VERDICT_LABELS, formatTimestamp } from '../../guide/labels.ts'
import { useSessionSnapshot } from '../../hooks/review-context.ts'

/** Shown once the server has the finish: the page is read-only from here, for good. */
export function FinishedBanner() {
  const { finished } = useSessionSnapshot().state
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
      <p className="text-xs text-muted-foreground">Delivered to the publisher. This version of the review is final; another round is a new version.</p>
    </section>
  )
}
