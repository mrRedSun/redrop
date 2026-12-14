import { ArrowRightIcon, GitBranchIcon, TriangleAlertIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { Ref } from '../../contract/guide.ts'
import { ATTENTION_LABELS, formatTimestamp, plural } from '../../guide/labels.ts'
import { filesOutsideStops } from '../../guide/model.ts'
import { useReviewModel } from '../../hooks/review-context.ts'
import type { Tour } from '../../hooks/use-tour.ts'
import { MarkdownBlock } from '../markdown-block.tsx'
import { ATTENTION_ICONS } from '../stop/attention-icons.ts'

function RefLabel({ value }: { readonly value: Ref }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1 font-mono text-xs">
      <span className="truncate">{value.label}</span>
      {value.sha && <span className="text-muted-foreground">{value.sha.slice(0, 7)}</span>}
    </span>
  )
}

function Stat({ label, value, tone }: { readonly label: string; readonly value: string; readonly tone?: string }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`mt-1 text-xl font-semibold tabular-nums ${tone ?? ''}`}>{value}</dd>
    </div>
  )
}

/** The first page of the tour: what the change is, how big, and what needs a human call. */
export function Overview({ tour }: { readonly tour: Tour }) {
  const review = useReviewModel()
  const { guide, diff } = review
  const outside = filesOutsideStops(review)

  return (
    <article aria-labelledby="overview-title" className="grid gap-6">
      <header className="grid gap-3">
        <p className="text-sm text-muted-foreground">Review guide{guide.repository ? ` · ${guide.repository}` : ''}</p>
        <h1 id="overview-title" className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{guide.title}</h1>
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <GitBranchIcon aria-hidden className="size-4 text-muted-foreground" />
          <RefLabel value={guide.base} />
          <ArrowRightIcon aria-label="to" className="size-3.5 text-muted-foreground" />
          <RefLabel value={guide.head} />
        </p>
        <p className="text-xs text-muted-foreground">
          Written {guide.author ? `by ${guide.author} ` : ''}on <time dateTime={guide.generatedAt}>{formatTimestamp(guide.generatedAt)}</time>
        </p>
      </header>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Files" value={diff.files.length.toLocaleString('en-US')} />
        <Stat label="Added lines" value={`+${diff.additions.toLocaleString('en-US')}`} tone="text-addition" />
        <Stat label="Removed lines" value={`-${diff.deletions.toLocaleString('en-US')}`} tone="text-deletion" />
        <Stat label="Stops" value={String(review.stops.length)} />
      </dl>

      {review.attention.length > 0 && (
        <section aria-labelledby="attention-title" className="grid gap-2">
          <h2 id="attention-title" className="text-sm font-semibold">Calls only you can make</h2>
          <ul className="flex flex-wrap gap-2">
            {review.attention.map(({ kind, count }) => {
              const Icon = ATTENTION_ICONS[kind]
              return (
                <li key={kind}>
                  <Badge variant="outline" className="gap-1.5 py-1 text-warning">
                    <Icon aria-hidden />
                    {ATTENTION_LABELS[kind]}
                    <span className="text-muted-foreground">{count}</span>
                  </Badge>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {review.unresolved > 0 && (
        <p role="note" className="flex items-start gap-2 rounded-md border border-dashed p-3 text-sm text-warning">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {plural(review.unresolved, 'part')} of this guide point at code that is not in the change. The stops show where.
        </p>
      )}

      <MarkdownBlock source={guide.overview} />

      {outside.length > 0 && (
        <section aria-labelledby="outside-title" className="grid gap-2">
          <h2 id="outside-title" className="text-sm font-semibold">Changed files no stop covers</h2>
          <ul className="grid gap-1 rounded-lg border bg-card p-3">
            {outside.map(file => (
              <li key={file.path} className="flex justify-between gap-3 font-mono text-xs">
                <span className="break-all">{file.path}</span>
                <span className="shrink-0"><span className="text-addition">+{file.additions}</span> <span className="text-deletion">-{file.deletions}</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div>
        <Button onClick={() => tour.next && tour.goTo(tour.next)}>
          Start the tour <ArrowRightIcon aria-hidden />
        </Button>
        <p className="mt-2 text-xs text-muted-foreground">Press J and K to move between stops.</p>
      </div>
    </article>
  )
}
