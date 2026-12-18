import { lazy, useEffect, useState } from 'react'
import { useReviewModel } from '../hooks/review-context.ts'
import { createDrafts, DraftContext } from '../hooks/use-drafts.ts'
import { useTour } from '../hooks/use-tour.ts'
import { useUnsavedWarning } from '../hooks/use-unsaved-warning.ts'
import { OVERVIEW } from '../navigation/navigation.ts'
import { LazyPart } from './lazy-part.tsx'
import { AgentPanel } from './shell/agent-panel.tsx'
import { ReviewHeader } from './shell/review-header.tsx'
import { StopView } from './stop/stop-view.tsx'
import { Overview } from './tour/overview.tsx'
import { Progress } from './tour/progress.tsx'
import { StopList } from './tour/stop-list.tsx'

// The finish dialog and its recap are a chunk of their own, fetched once the
// tour has rendered, so they are ready before the reviewer reaches the end.
const loadFinishDialog = () => import('./finish/finish-dialog.tsx')
const FinishDialog = lazy(() => loadFinishDialog().then(module => ({ default: module.FinishDialog })))

function UnloadWarning() {
  useUnsavedWarning()
  return null
}

export function ReviewPage() {
  const review = useReviewModel()
  const tour = useTour()
  const [drafts] = useState(createDrafts)
  const [finishing, setFinishing] = useState(false)
  const [finishOpened, setFinishOpened] = useState(false)
  const [agentOpen, setAgentOpen] = useState(false)
  const current = tour.view.kind === 'stop' ? review.stops[tour.view.index]! : null
  const finish = () => {
    setFinishOpened(true)
    setFinishing(true)
  }
  useEffect(() => {
    void loadFinishDialog().catch(() => {})
  }, [])
  return (
    <DraftContext.Provider value={drafts}>
      <UnloadWarning />
      <a
        href="#review-main"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-background focus:p-3"
      >
        Skip to content
      </a>
      <ReviewHeader
        onFinish={finish}
        onOverview={() => tour.goTo(OVERVIEW)}
        agentOpen={agentOpen}
        onToggleAgent={() => {
          setAgentOpen(!agentOpen)
          if (!agentOpen) window.scrollTo({ top: 0 })
        }}
      />
      <div className="frame page">
        {agentOpen && <AgentPanel onClose={() => setAgentOpen(false)} />}
        <div className={current ? 'workspace' : undefined}>
          {current && (
            <aside aria-label="Tour" className="rail">
              <Progress />
              <details key={current.stop.id} className="rail-compact min-[1080px]:hidden">
                <summary>{current.stop.title}</summary>
                <StopList tour={tour} />
              </details>
              <div className="hidden min-[1080px]:block">
                <StopList tour={tour} />
                <p className="keys mt-5 text-sm text-muted-foreground">
                  <kbd>J</kbd> Next <kbd className="ml-2">K</kbd> Back
                </p>
              </div>
            </aside>
          )}
          <main id="review-main" tabIndex={-1} className="min-w-0 outline-none">
            <div key={current ? current.index : 'overview'} className="tour-page" data-direction={tour.direction}>
              {current ? (
                <StopView resolved={current} tour={tour} onFinish={finish} />
              ) : (
                <Overview tour={tour} onFinish={finish} />
              )}
            </div>
          </main>
        </div>
      </div>
      {finishOpened && (
        <LazyPart>
          <FinishDialog open={finishing} onOpenChange={setFinishing} tour={tour} />
        </LazyPart>
      )}
    </DraftContext.Provider>
  )
}
