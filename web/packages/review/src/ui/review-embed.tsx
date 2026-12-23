// The review tour inside another page (the content apex's landing page,
// web/marketing): the real rail, stops and overview over a ReviewEnvironment
// the host builds (environment.ts), with the view kept in
// memory. It has no header, unsaved-changes warning or finish dialog, and it
// never touches the address bar, global keys or the window's scroll
// position. Finishing the last stop opens the Agent view instead: the
// committed events, as the publishing agent reads them.
import { useState } from 'react'
import { ReviewContext, useReviewModel, useSessionSnapshot, type ReviewEnvironment } from '../hooks/review-context.ts'
import { createDrafts, DraftContext } from '../hooks/use-drafts.ts'
import { useTour } from '../hooks/use-tour.ts'
import { AgentPanel } from './shell/agent-panel.tsx'
import { StopView } from './stop/stop-view.tsx'
import { Overview } from './tour/overview.tsx'
import { Progress } from './tour/progress.tsx'
import { StopList } from './tour/stop-list.tsx'

const FIRST_STOP = { kind: 'stop', index: 0 } as const

function EmbeddedTour() {
  const review = useReviewModel()
  const tour = useTour({ url: false, keys: false, scroll: false, start: FIRST_STOP })
  const [drafts] = useState(createDrafts)
  const [agentOpen, setAgentOpen] = useState(false)
  const current = tour.view.kind === 'stop' ? review.stops[tour.view.index]! : null
  const finish = () => setAgentOpen(true)
  return (
    <DraftContext.Provider value={drafts}>
      {agentOpen && <AgentPanel onClose={() => setAgentOpen(false)} />}
      <div className={current ? 'workspace' : undefined}>
        {current && (
          <aside aria-label="Tour" className="rail">
            <Progress />
            <StopList tour={tour} />
          </aside>
        )}
        <div className="min-w-0">
          <div key={current ? current.index : 'overview'} className="tour-page" data-direction={tour.direction}>
            {current ? <StopView resolved={current} tour={tour} onFinish={finish} /> : <Overview tour={tour} onFinish={finish} />}
          </div>
        </div>
      </div>
    </DraftContext.Provider>
  )
}

function SessionGate() {
  const { load } = useSessionSnapshot()
  if (load.status !== 'ready') return null
  return <EmbeddedTour />
}

/** An embedded tour. The root carries .review-scope, so the review page's color roles apply inside it only. */
export function ReviewEmbed({ environment, className }: { readonly environment: ReviewEnvironment; readonly className?: string }) {
  return (
    <ReviewContext.Provider value={environment}>
      <div className={className ? `review-scope ${className}` : 'review-scope'}>
        <SessionGate />
      </div>
    </ReviewContext.Provider>
  )
}
