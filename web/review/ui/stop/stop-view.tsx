import { ArrowRightIcon, ChevronLeftIcon, ChevronRightIcon, FlagIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ResolvedStop } from '../../guide/model.ts'
import { LineSelectionContext, useLineSelectionState } from '../../hooks/use-line-selection.ts'
import { useReadOnly, useReviewModel } from '../../hooks/review-context.ts'
import type { Tour } from '../../hooks/use-tour.ts'
import { MarkdownBlock } from '../markdown-block.tsx'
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

/** One stop of the tour. Remount it per stop (key by id) so a half-picked range does not carry over. */
export function StopView({ resolved, tour, onFinish }: StopViewProps) {
  const review = useReviewModel()
  const readOnly = useReadOnly()
  const selection = useLineSelectionState()
  const { stop, index } = resolved
  const total = review.stops.length
  const nextStop = tour.next?.kind === 'stop' ? review.stops[tour.next.index] : null

  return (
    <LineSelectionContext.Provider value={selection}>
      <article aria-labelledby={`stop-title-${stop.id}`} className="grid gap-6">
        <header className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">Stop {index + 1} of {total}</p>
            <div className="flex gap-1">
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Previous (K)"
                title="Previous (K)"
                disabled={!tour.previous}
                onClick={() => tour.previous && tour.goTo(tour.previous)}
              >
                <ChevronLeftIcon />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label="Next stop (J)"
                title="Next stop (J)"
                disabled={!tour.next}
                onClick={() => tour.next && tour.goTo(tour.next)}
              >
                <ChevronRightIcon />
              </Button>
            </div>
          </div>
          <h2 id={`stop-title-${stop.id}`} className="text-xl font-semibold tracking-tight text-balance sm:text-2xl">{stop.title}</h2>
        </header>

        <MarkdownBlock source={stop.summary} />
        {stop.attention && <AttentionCallout attention={stop.attention} />}

        {resolved.excerpts.length > 0 && (
          <section aria-label="Excerpts" className="grid gap-4">
            {resolved.excerpts.map((excerpt, position) => <ExcerptBlock key={position} resolved={excerpt} stopId={stop.id} />)}
          </section>
        )}
        <UnplacedNotes notes={resolved.notes} />
        <StopFiles files={resolved.files} stopId={stop.id} />
        <Questions questions={stop.questions} stopId={stop.id} />
        <StopResponse stopId={stop.id} />

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          {nextStop ? (
            <Button variant="outline" className="h-auto max-w-full justify-start py-2 text-left" onClick={() => tour.next && tour.goTo(tour.next)}>
              <span className="min-w-0">
                <span className="block text-xs text-muted-foreground">Next</span>
                <span className="block truncate whitespace-normal">{nextStop.stop.title}</span>
              </span>
              <ArrowRightIcon aria-hidden />
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">That was the last stop.</p>
          )}
          {!nextStop && !readOnly && (
            <Button onClick={onFinish}>
              <FlagIcon aria-hidden /> Finish review
            </Button>
          )}
        </footer>
      </article>
    </LineSelectionContext.Provider>
  )
}
