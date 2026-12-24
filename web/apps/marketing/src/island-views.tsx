// The landing page's island components (islands.tsx mounts them): the real
// review tour over the demo's in-memory transport, and the dashboard's
// artifact list, version list and comment thread on the fixtures, with
// in-memory lifecycle controls (revoke, restore, rotate, rollback, resolve).
import { useState, useSyncExternalStore } from 'react'
import { EmptyState } from '@redrop/ui/components/empty-state'
import { Badge } from '@redrop/ui/ui/badge'
import { Button } from '@redrop/ui/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@redrop/ui/ui/tabs'
import { ArtifactStatusTabs, ArtifactTable, type ArtifactRow } from '@redrop/artifact-views/artifact-table'
import { FeedbackThread } from '@redrop/artifact-views/feedback-thread'
import { VersionList } from '@redrop/artifact-views/version-list'
import { createDemoTransport } from '@redrop/review/demo/demo-transport'
import type { ReviewModel } from '@redrop/review/guide/model'
import type { DemoControls, ReviewEnvironment } from '@redrop/review/hooks/review-context'
import { createReviewEnvironment, type ReviewWorkers } from '@redrop/review/environment'
import { ReviewEmbed } from '@redrop/review/ui/review-embed'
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

const ROTATED_SLUGS = [
  'cedar-harbor-flint-wren',
  'copper-meadow-quilt-lark',
  'cobalt-pine-ribbon-dove',
  'velvet-brook-maple-sage',
] as const

export function DashboardIslandView({ data, host = '' }: { data: DashboardIsland; host?: string }) {
  const [status, setStatus] = useState('all')
  const [statusOverrides, setStatusOverrides] = useState<Record<string, ArtifactRow['status']>>({})
  const [rotationCount, setRotationCount] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)

  const artifacts = data.artifacts.map(a => {
    const nextStatus = statusOverrides[a.id]
    if (!nextStatus) return a
    return { ...a, status: nextStatus, online: nextStatus === 'active' ? a.online : false }
  })
  const rows = artifacts.filter(a => status === 'all' || a.status === status)
  const activeCount = artifacts.filter(a => a.status === 'active').length
  const modified = Object.keys(statusOverrides).length > 0 || notice !== null

  const toggleRevoke = (a: ArtifactRow) => {
    const next = a.status === 'revoked' ? 'active' : 'revoked'
    setStatusOverrides(prev => ({ ...prev, [a.id]: next }))
    setNotice(next === 'revoked'
      ? `Revoked "${a.title}". Existing links now answer 404 until restored.`
      : `Restored "${a.title}". The link is live again.`)
  }

  const rotateLink = (a: ArtifactRow) => {
    const slug = ROTATED_SLUGS[rotationCount % ROTATED_SLUGS.length]!
    setRotationCount(c => c + 1)
    if (a.e2e) {
      setNotice(`Rotated "${a.title}" to /e/${slug}#k=<same key>. The previous slug stopped working immediately; the encryption key did not change.`)
      return
    }
    const link = host ? `${slug}.${host}` : slug
    setNotice(`Rotated "${a.title}" to ${link}. The previous slug stopped working immediately.`)
  }

  const reset = () => {
    setStatusOverrides({})
    setRotationCount(0)
    setNotice(null)
    setStatus('all')
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ArtifactStatusTabs value={status} onValueChange={setStatus} />
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="outline">{activeCount} active</Badge>
          <Badge variant="outline">{artifacts.length} total</Badge>
          {modified && (
            <Button type="button" size="sm" variant="ghost" onClick={reset}>
              Reset demo
            </Button>
          )}
        </div>
      </div>
      {notice && (
        <p role="status" className="rounded-md border bg-card px-3 py-2 text-xs text-foreground">
          {notice}
        </p>
      )}
      <div className="mk-dashboard-table">
        <ArtifactTable
          rows={rows}
          now={data.now}
          empty={<EmptyState title="Nothing matches" hint="No fixture artifact has this status." />}
          renderTitle={(_, content) => <span className="flex items-center gap-1.5 font-medium">{content}</span>}
          renderActions={(a) => {
            if (a.status === 'active') {
              return (
                <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                  <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => rotateLink(a)} aria-label={`Rotate link for ${a.title}`}>
                    Rotate
                  </Button>
                  <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => toggleRevoke(a)} aria-label={`Revoke ${a.title}`}>
                    Revoke
                  </Button>
                </div>
              )
            }
            if (a.status === 'revoked') {
              return (
                <div className="flex items-center justify-end whitespace-nowrap">
                  <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => toggleRevoke(a)} aria-label={`Restore ${a.title}`}>
                    Restore
                  </Button>
                </div>
              )
            }
            return null
          }}
        />
        <p className="mk-table-hint" aria-hidden="true">Scroll table horizontally for actions</p>
      </div>
    </div>
  )
}

export function HistoryIsland({ data, comments, doc }: { data: DashboardIsland; comments: CommentStore; doc?: Document }) {
  const sent = useSyncExternalStore(comments.subscribe, comments.list)
  const initialLive = data.versions.find(v => v.current)?.number ?? 0
  const [liveVersion, setLiveVersion] = useState(initialLive)
  const [resolvedMap, setResolvedMap] = useState<Record<string, Date | null>>({})
  const [tab, setTab] = useState(sent.length ? 'feedback' : 'versions')
  const [seen, setSeen] = useState(sent.length)
  // A comment sent from the hero panel opens the thread it landed in.
  if (sent.length !== seen) {
    setSeen(sent.length)
    setTab('feedback')
  }

  const versions = data.versions.map(v => ({ ...v, current: v.number === liveVersion }))
  const allComments = [...data.comments, ...sent].map(c =>
    Object.hasOwn(resolvedMap, c.id) ? { ...c, resolved_at: resolvedMap[c.id]! } : c,
  )
  const openCount = allComments.filter(c => c.resolved_at === null).length
  const modified = liveVersion !== initialLive || Object.keys(resolvedMap).length > 0

  const activate = (versionNumber: number) => {
    setLiveVersion(versionNumber)
    doc?.dispatchEvent(new CustomEvent('mk:version', { detail: versionNumber }))
  }

  const reset = () => {
    activate(initialLive)
    setResolvedMap({})
  }

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList>
          <TabsTrigger value="versions">Versions ({versions.length})</TabsTrigger>
          <TabsTrigger value="feedback">Feedback ({openCount} open)</TabsTrigger>
        </TabsList>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {liveVersion !== initialLive && (
            <span role="status" className="text-foreground font-medium">
              Serving v{liveVersion} on the same link
            </span>
          )}
          {modified && (
            <Button type="button" size="sm" variant="ghost" onClick={reset}>
              Reset demo
            </Button>
          )}
        </div>
      </div>
      <TabsContent value="versions" className="pt-3">
        <div className="mk-history-versions">
          <VersionList versions={versions} onActivate={v => activate(v.number)} />
          <p className="mk-table-hint" aria-hidden="true">Scroll table horizontally for size and notes</p>
        </div>
      </TabsContent>
      <TabsContent value="feedback" className="pt-3">
        <FeedbackThread
          comments={allComments}
          liveVersion={liveVersion}
          now={data.now}
          onResolve={(c, resolved) => setResolvedMap(prev => ({ ...prev, [c.id]: resolved ? new Date(data.now) : null }))}
        />
      </TabsContent>
    </Tabs>
  )
}
