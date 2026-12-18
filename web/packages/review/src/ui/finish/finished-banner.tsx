import { CheckIcon } from 'lucide-react'
import { REVIEW_VERDICT_LABELS, formatTimestamp } from '../../guide/labels.ts'
import { useReviewModel, useSessionSnapshot } from '../../hooks/review-context.ts'
import { PageTitle } from '../page-title.tsx'

export function FinishedBanner() {
  const review = useReviewModel()
  const { finished } = useSessionSnapshot().confirmed
  if (!finished) return null
  return (
    <section className="finished grid gap-4" aria-live="polite">
      <span className="seal check">
        <CheckIcon aria-hidden className="size-9" />
      </span>
      <PageTitle text="Review complete" />
      <p>
        {review.guide.title} · <strong>{REVIEW_VERDICT_LABELS[finished.verdict]}</strong>
      </p>
      {finished.summary && <p className="max-h-56 overflow-auto whitespace-pre-wrap">{finished.summary}</p>}
      <time className="meta text-sm text-muted-foreground" dateTime={finished.at}>
        {formatTimestamp(finished.at)}
      </time>
      <p>This version is final. Another round needs a new version.</p>
    </section>
  )
}
