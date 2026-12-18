import { ArrowRightIcon, Clock3Icon, GitPullRequestIcon, HardDriveIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { formatTimestamp, plural } from '../../guide/labels.ts'
import { filesOutsideStops } from '../../guide/model.ts'
import { useReviewEnvironment, useSessionSnapshot } from '../../hooks/review-context.ts'
import { useDisclosure } from '../../hooks/use-identity.ts'
import type { Tour } from '../../hooks/use-tour.ts'
import { MarkdownBlock } from '../markdown-block.tsx'
import { PageTitle } from '../page-title.tsx'
import { Progress } from './progress.tsx'
import { StopList } from './stop-list.tsx'
import { FinishedBanner } from '../finish/finished-banner.tsx'

export function Overview({ tour, onFinish }: { readonly tour: Tour; readonly onFinish: () => void }) {
  const { review } = useReviewEnvironment()
  const disclosure = useDisclosure()
  const { state } = useSessionSnapshot()
  const { guide, diff, stops } = review
  const [purpose, ...details] = guide.overview.trim().split(/\r?\n\s*\r?\n/u)
  const outside = filesOutsideStops(review)
  const next = stops.find(
    ({ stop }) => !state.verdicts.has(stop.id) || stop.questions.some((q) => !state.answers.has(q.id)),
  )
  const minutes = stops.reduce((sum, resolved) => sum + resolved.minutes, 0)
  const refs = [guide.base, guide.head]
  return (
    <article className="launch" aria-labelledby="tour-heading">
      <section className="launch-copy hero">
        {state.finished ? (
          <FinishedBanner />
        ) : (
          <>
            <p className="eyebrow flex items-center gap-2 text-sm font-semibold text-link">
              <GitPullRequestIcon className="size-5 shrink-0" aria-hidden />
              {guide.title}
            </p>
            <PageTitle text={guide.tldr} />
            {purpose && <MarkdownBlock source={purpose} className="lede text-lg leading-7 text-muted-foreground" />}
          </>
        )}
        <div className="meta flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <span className="font-mono">{refs.map((ref) => ref.sha?.slice(0, 7) ?? ref.label).join(' → ')}</span>
          <span>{plural(diff.files.length, 'file')}</span>
          <span className="font-mono">
            <span className="text-addition">+{diff.additions}</span>{' '}
            <span className="text-deletion">−{diff.deletions}</span>
          </span>
        </div>
        <Progress />
        {!state.finished && (
          <div className="actions flex flex-wrap items-center gap-4">
            <Button
              className="primary-action"
              onClick={() => (next ? tour.goTo({ kind: 'stop', index: next.index }) : onFinish())}
            >
              {!next ? 'Finish review' : state.viewed.size ? 'Resume review' : 'Start review'}
              <ArrowRightIcon aria-hidden />
            </Button>
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Clock3Icon aria-hidden className="size-4" />~{minutes} min total
            </span>
          </div>
        )}
        <p className="note flex items-center gap-2 text-sm text-muted-foreground">
          <HardDriveIcon className="size-4 shrink-0" aria-hidden />
          {disclosure}
        </p>
        {review.unresolved > 0 && (
          <p role="note" className="text-warning">
            Unresolved code references: {review.unresolved}
          </p>
        )}
        <details className="about border-t">
          <summary>
            About this change{outside.length > 0 && ` · ${plural(outside.length, 'file')} outside the tour`}
          </summary>
          <MarkdownBlock source={state.finished ? guide.overview : details.join('\n\n')} />
          <div className="mt-3 text-sm text-muted-foreground">
            <p>
              {guide.repository} · {guide.author ?? 'Unknown author'} (unverified) ·{' '}
              {formatTimestamp(guide.generatedAt)}
            </p>
            {refs.map((ref, index) => (
              <p key={index} className="font-mono">
                {ref.label} {ref.sha}
              </p>
            ))}
            {outside.length > 0 && (
              <>
                <h2 className="mt-3 font-medium">Outside the tour</h2>
                <ul>
                  {outside.map((file) => (
                    <li key={file.path} className="font-mono">
                      {file.path}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </details>
      </section>
      <section className="decisions min-w-0">
        <h2 className="mb-3 text-xl font-bold tracking-tight">
          {guide.stops.some((s) => s.questions.length) ? 'Your decisions' : 'Review stops'}
        </h2>
        <StopList tour={tour} />
      </section>
    </article>
  )
}
