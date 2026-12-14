import { useState } from 'react'
import { ListIcon } from 'lucide-react'
import { Collapsible } from 'radix-ui'
import { Button } from '@/components/ui/button'
import { useReviewModel, useSessionSnapshot } from '../hooks/review-context.ts'
import { useTour } from '../hooks/use-tour.ts'
import { useUnsavedWarning } from '../hooks/use-unsaved-warning.ts'
import { FinishDialog } from './finish/finish-dialog.tsx'
import { FinishedBanner } from './finish/finished-banner.tsx'
import { AgentPanel } from './shell/agent-panel.tsx'
import { ReviewHeader } from './shell/review-header.tsx'
import { StopView } from './stop/stop-view.tsx'
import { Overview } from './tour/overview.tsx'
import { StopList } from './tour/stop-list.tsx'

/**
 * The review page once the guide and the reviewer's earlier responses are loaded. A container
 * query lays it out: on a wide container the stop list is a sticky aside, on a narrow one it
 * folds into a disclosure above the content.
 */
export function ReviewPage() {
  const review = useReviewModel()
  const { state } = useSessionSnapshot()
  const tour = useTour()
  const [finishing, setFinishing] = useState(false)
  const [agentOpen, setAgentOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  useUnsavedWarning()
  const viewed = review.stops.filter(stop => state.viewed.has(stop.stop.id)).length
  const current = tour.view.kind === 'stop' ? review.stops[tour.view.index]! : null

  return (
    <div className="min-h-dvh bg-background">
      <a href="#review-main" className="rd-focus sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2">
        Skip to content
      </a>
      <ReviewHeader onFinish={() => setFinishing(true)} agentOpen={agentOpen} onToggleAgent={() => setAgentOpen(open => !open)} />
      <div className="@container mx-auto max-w-[100rem] px-4 py-6 sm:px-6">
        <div className="grid gap-6 @5xl:grid-cols-[minmax(0,1fr)_20rem] @5xl:gap-10">
          <Collapsible.Root open={listOpen} onOpenChange={setListOpen} className="rounded-lg border bg-card @5xl:hidden">
            <Collapsible.Trigger asChild>
              <Button variant="ghost" className="w-full justify-between px-3">
                <span className="flex items-center gap-2"><ListIcon aria-hidden /> Stops</span>
                <span className="text-xs text-muted-foreground">{viewed} of {review.stops.length} seen</span>
              </Button>
            </Collapsible.Trigger>
            <Collapsible.Content className="border-t p-2">
              <StopList tour={{ ...tour, goTo: view => { setListOpen(false); tour.goTo(view) } }} />
            </Collapsible.Content>
          </Collapsible.Root>

          <main id="review-main" tabIndex={-1} className="grid min-w-0 content-start gap-6 outline-none @5xl:max-w-4xl">
            <FinishedBanner />
            {agentOpen && <AgentPanel onClose={() => setAgentOpen(false)} />}
            {current ? <StopView key={current.stop.id} resolved={current} tour={tour} onFinish={() => setFinishing(true)} /> : <Overview tour={tour} />}
          </main>

          <aside aria-label="Tour" className="hidden @5xl:block">
            <div className="sticky top-20 grid max-h-[calc(100dvh-6rem)] gap-2 overflow-y-auto">
              <p className="px-2 text-xs font-medium text-muted-foreground">{viewed} of {review.stops.length} stops seen</p>
              <StopList tour={tour} />
            </div>
          </aside>
        </div>
      </div>
      <FinishDialog open={finishing} onOpenChange={setFinishing} />
    </div>
  )
}
