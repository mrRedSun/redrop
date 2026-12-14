// Mounting the review page, shared by the production entry (entry.tsx) and
// the demo (demo/main.tsx): apply the remembered theme, load the two
// members, decode them, then build the environment and start the session.
// Each caller supplies where the members come from, how responses travel
// and how the preview workers start.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { browserTimers } from '../share/lifecycle.ts'
import type { CreateWorker } from '../share/preview/worker-job.ts'
import { loadReview } from './guide/decode.ts'
import type { GuideFiles } from './guide/files.ts'
import type { ReviewModel } from './guide/model.ts'
import type { DemoControls, EarlierRound } from './hooks/review-context.ts'
import { createHighlightCache } from './render/highlight.ts'
import { createMarkdownCache } from './render/markdown.ts'
import { browserEventEnvironment } from './responses/environment.ts'
import { ReviewSession } from './responses/session.ts'
import type { ReviewTransport } from './responses/transport.ts'
import { applyTheme, pageStorage, readPreference } from './theme/theme.ts'
import { ReviewApp } from './ui/review-app.tsx'
import { GuideErrorPage, LoadingPage } from './ui/status-pages.tsx'

export interface ReviewWorkers {
  readonly highlight: CreateWorker
  readonly markdown: CreateWorker
}

export interface MountOptions {
  readonly container: Element
  readonly loadFiles: () => Promise<GuideFiles>
  readonly workers: ReviewWorkers
  /** How responses travel for this guide, and the demo's controls in the demo. */
  readonly connect: (review: ReviewModel) => { readonly transport: ReviewTransport; readonly demo: DemoControls | null }
  /** Set on an earlier round's page, which is read-only. */
  readonly earlier?: EarlierRound | null
}

export async function mountReview(options: MountOptions): Promise<void> {
  applyTheme(document.documentElement, readPreference(pageStorage()))
  const root = createRoot(options.container)
  root.render(<LoadingPage label="Loading the review guide" />)
  const files = await options.loadFiles()
  const loaded = files.ok ? loadReview(files.guide, files.diff) : { ok: false as const, problems: files.problems, total: files.problems.length }
  if (!loaded.ok) {
    root.render(<GuideErrorPage problems={loaded.problems} total={loaded.total} />)
    return
  }
  const { review } = loaded
  document.title = `Review: ${review.guide.title}`
  const { transport, demo } = options.connect(review)
  const session = new ReviewSession(review, transport, browserEventEnvironment)
  void session.start()
  const environment = {
    review,
    session,
    markdown: createMarkdownCache({ create: options.workers.markdown, timers: browserTimers, window }),
    highlight: createHighlightCache({ create: options.workers.highlight, timers: browserTimers }),
    demo,
    earlier: options.earlier ?? null,
  }
  root.render(
    <StrictMode>
      <ReviewApp environment={environment} />
    </StrictMode>,
  )
}
