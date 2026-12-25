// The landing page's live components, loaded lazily by entry.ts: each
// island (island-views.tsx) mounts over its server-rendered fallback, on the
// fixtures in the page's data islands. A fixture that fails to decode
// leaves the fallback in place. Nothing here talks to a server.
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { loadReview } from '@redrop/review/guide/decode'
import type { CommentStore } from './comments.ts'
import { dashboardIsland, reviewIsland, type DashboardIsland } from './fixtures.ts'
import { DashboardIslandView, HistoryIsland, ReviewIsland } from './island-views.tsx'
import { fixtureWorkers } from './replies.ts'

function mount(root: HTMLElement, node: ReactNode): void {
  root.querySelector('.mk-fallback')?.remove()
  root.dataset.mkMounted = ''
  createRoot(root).render(node)
}

/** Mount every island on doc whose fixture decodes. */
export function mountIslands(doc: Document, comments: CommentStore): void {
  const reviewRoot = doc.getElementById('mk-review')
  if (reviewRoot) {
    try {
      const island = reviewIsland(doc)
      const loaded = loadReview(island.guide, island.diff)
      if (loaded.ok) mount(reviewRoot, <ReviewIsland review={loaded.review} workers={fixtureWorkers(island.replies)} />)
    } catch {
      // The fallback stays.
    }
  }
  let dashboard: DashboardIsland | null = null
  try {
    dashboard = dashboardIsland(doc)
  } catch {
    return
  }
  const host = doc.body.dataset.mkHost ?? ''
  const listRoot = doc.getElementById('mk-dashboard')
  if (listRoot) mount(listRoot, <DashboardIslandView data={dashboard} host={host} />)
  const historyRoot = doc.getElementById('mk-history')
  if (historyRoot) mount(historyRoot, <HistoryIsland data={dashboard} comments={comments} doc={doc} />)
}
