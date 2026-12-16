// The landing page's island components (islands.tsx mounts them): the real
// review tour over the demo's in-memory transport, and the dashboard's
// artifact list, version list and comment thread on the fixtures.
import { useState, useSyncExternalStore } from 'react'
import { EmptyState } from '@/components/empty-state'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ArtifactStatusTabs, ArtifactTable } from '@/features/artifacts/components/artifact-table'
import { FeedbackThread } from '@/features/artifacts/components/feedback-thread'
import { VersionList } from '@/features/artifacts/components/version-list'
import { createDemoTransport } from '../review/demo/demo-transport.ts'
import type { ReviewModel } from '../review/guide/model.ts'
import type { DemoControls, ReviewEnvironment } from '../review/hooks/review-context.ts'
import { createReviewEnvironment, type ReviewWorkers } from '../review/environment.ts'
import { ReviewEmbed } from '../review/ui/review-embed.tsx'
import type { CommentStore } from './comments.ts'
import type { DashboardIsland } from './fixtures.ts'

// ---- review guide ----

/** One round of the tour: a fresh in-memory transport and session. restart starts the next one. */
function startRound(review: ReviewModel, workers: ReviewWorkers, restart: () => void): ReviewEnvironment {
  const transport = createDemoTransport({
    review,
    guideKey: `${review.guide.diffSha256}@${review.guide.generatedAt}`,
    storage: null,
    now: () => new Date().toISOString(),
    random: Math.random,
    sleep: ms => new Promise(resolve => window.setTimeout(resolve, ms)),
    failureRate: 0,
    minLatencyMs: 120,
    maxLatencyMs: 320,
  })
  const demo: DemoControls = {
    persistent: false,
    note: 'Responses stay on this page until you reload it.',
    history: transport.history,
    reset: () => {
      transport.reset()
      restart()
    },
  }
  return createReviewEnvironment(review, transport, workers, demo, null)
}

export function ReviewIsland({ review, workers }: { review: ReviewModel; workers: ReviewWorkers }) {
  const [round, setRound] = useState(() => ({ number: 0, environment: start(0) }))
  function start(number: number): ReviewEnvironment {
    return startRound(review, workers, () => setRound({ number: number + 1, environment: start(number + 1) }))
  }
  return <ReviewEmbed key={round.number} environment={round.environment} className="mk-review-embed" />
}

// ---- dashboard ----

export function DashboardIslandView({ data }: { data: DashboardIsland }) {
  const [status, setStatus] = useState('all')
  const rows = data.artifacts.filter((a) => status === 'all' || a.status === status)
  return (
    <div className="flex flex-col gap-4">
      <ArtifactStatusTabs value={status} onValueChange={setStatus} />
      <ArtifactTable
        rows={[...rows]}
        now={data.now}
        empty={<EmptyState title="Nothing matches" hint="No fixture artifact has this status." />}
        renderTitle={(_, content) => <span className="flex items-center gap-1.5 font-medium">{content}</span>}
      />
    </div>
  )
}

export function HistoryIsland({ data, comments }: { data: DashboardIsland; comments: CommentStore }) {
  const sent = useSyncExternalStore(comments.subscribe, comments.list)
  const [tab, setTab] = useState(sent.length ? 'feedback' : 'versions')
  const [seen, setSeen] = useState(sent.length)
  // A comment sent from the hero panel opens the thread it landed in.
  if (sent.length !== seen) {
    setSeen(sent.length)
    setTab('feedback')
  }
  const live = data.versions.find((v) => v.current)?.number ?? 0
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList>
        <TabsTrigger value="versions">Versions</TabsTrigger>
        <TabsTrigger value="feedback">Feedback</TabsTrigger>
      </TabsList>
      <TabsContent value="versions" className="pt-3">
        <VersionList versions={data.versions} />
      </TabsContent>
      <TabsContent value="feedback" className="pt-3">
        <FeedbackThread comments={[...data.comments, ...sent]} liveVersion={live} now={data.now} />
      </TabsContent>
    </Tabs>
  )
}
