import { ArrowLeftIcon, ArrowRightIcon, Clock3Icon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ResolvedStop } from '../../guide/model.ts'
import { LineSelectionContext, useLineSelectionState } from '../../hooks/use-line-selection.ts'
import { useReadOnly, useReviewModel } from '../../hooks/review-context.ts'
import type { Tour } from '../../hooks/use-tour.ts'
import { OVERVIEW } from '../../navigation/navigation.ts'
import { MarkdownBlock } from '../markdown-block.tsx'
import { PageTitle } from '../page-title.tsx'
import { ResponseNotice } from '../shell/response-notice.tsx'
import { AttentionCallout } from './attention.tsx'
import { ExcerptBlock } from './excerpt-block.tsx'
import { Questions } from './questions.tsx'
import { StopFiles } from './stop-files.tsx'
import { StopResponse } from './stop-response.tsx'
import { UnplacedNotes } from './unplaced-notes.tsx'

export interface StopViewProps {
  readonly resolved: ResolvedStop
  readonly tour: Tour
  readonly onFinish: () => void
}

export function StopView({ resolved, tour, onFinish }: StopViewProps) {
  const review = useReviewModel()
  const readOnly = useReadOnly()
  const selection = useLineSelectionState()
  const { stop, index } = resolved
  const next = tour.next
  const advance = next ? () => tour.goTo(next) : readOnly ? () => tour.goTo(OVERVIEW) : onFinish
  const action = next ? 'Next stop' : readOnly ? 'Overview' : 'Finish review'
  return (
    <LineSelectionContext.Provider value={selection}>
      <article className="stop grid min-w-0 gap-5" aria-labelledby="tour-heading">
        <header className="stop-head grid gap-3">
          <div className="flex items-center gap-2 text-sm font-medium whitespace-nowrap text-muted-foreground sm:gap-3">
            <span className="text-link">
              Stop {index + 1} of {review.stops.length}
            </span>
            <span className="flex items-center gap-1">
              <Clock3Icon aria-hidden className="hidden size-4 min-[360px]:block" />~{resolved.minutes} min
            </span>
            <div className="ml-auto flex gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Previous (K)"
                title="Previous (K)"
                onClick={() => tour.previous && tour.goTo(tour.previous)}
              >
                <ArrowLeftIcon />
              </Button>
              <Button variant="outline" title={next ? 'Next stop (J)' : action} onClick={advance}>
                {action}
                <ArrowRightIcon className="hidden min-[360px]:block" />
              </Button>
            </div>
          </div>
          <PageTitle text={stop.headline} largest="m" />
        </header>
        {stop.summary && (
          <section className="stop-section grid min-w-0 gap-1.5">
            <h2 className="font-bold">What you need to know</h2>
            <MarkdownBlock source={stop.summary} className="leading-6" />
          </section>
        )}
        {stop.attention && <AttentionCallout attention={stop.attention} />}
        <div className="stop-respond grid min-w-0 gap-3">
          <ResponseNotice />
          <Questions questions={stop.questions} stopId={stop.id} />
          <StopResponse stopId={stop.id} />
        </div>
        {resolved.excerpts.length > 0 && (
          <section aria-label="Excerpts" className="excerpts grid min-w-0 gap-4">
            {resolved.excerpts.map((excerpt, position) => (
              <ExcerptBlock key={position} resolved={excerpt} stopId={stop.id} />
            ))}
          </section>
        )}
        <UnplacedNotes notes={resolved.notes} />
        <StopFiles files={resolved.files} stopId={stop.id} />
        <footer className="stop-foot flex items-center justify-between gap-2 border-t pt-5">
          <Button variant="ghost" onClick={() => tour.previous && tour.goTo(tour.previous)}>
            <ArrowLeftIcon />
            Back
          </Button>
          <Button className="primary-action" onClick={advance}>
            {action}
            <ArrowRightIcon className="hidden min-[360px]:block" />
          </Button>
        </footer>
      </article>
    </LineSelectionContext.Provider>
  )
}
