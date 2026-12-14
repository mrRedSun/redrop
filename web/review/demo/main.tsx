// The phase 1 demo entry: the sample guide next to this page, responses
// kept by the demo transport. Phase 2 replaces this file with a share-build
// entry that reads the guide artifact and talks to redrop's endpoint.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { browserTimers } from '../../share/lifecycle.ts'
import { loadReview } from '../guide/decode.ts'
import type { ReviewModel } from '../guide/model.ts'
import { createHighlightCache } from '../render/highlight.ts'
import { createMarkdownCache } from '../render/markdown.ts'
import { createHighlightWorker, createMarkdownWorker } from '../render/workers.ts'
import { browserEventEnvironment } from '../responses/environment.ts'
import { ReviewSession } from '../responses/session.ts'
import { applyTheme, readPreference } from '../theme/theme.ts'
import { ReviewApp } from '../ui/review-app.tsx'
import { GuideErrorPage, LoadingPage } from '../ui/status-pages.tsx'
import { browserStorage, createDemoTransport } from './demo-transport.ts'
import { loadGuideFiles } from './load-sample.ts'
import '../styles/review.css'

/** Responses are kept per guide revision: the diff it reviews and when it was written. */
function guideKey(review: ReviewModel): string {
  return `${review.guide.diffSha256}@${review.guide.generatedAt}`
}

function environmentFor(review: ReviewModel) {
  const transport = createDemoTransport({
    review,
    guideKey: guideKey(review),
    now: () => new Date().toISOString(),
    storage: browserStorage(),
    random: Math.random,
    sleep: ms => new Promise(resolve => window.setTimeout(resolve, ms)),
    failureRate: 0.12,
    minLatencyMs: 250,
    maxLatencyMs: 900,
  })
  const session = new ReviewSession(review, transport, browserEventEnvironment)
  void session.start()
  return {
    review,
    session,
    markdown: createMarkdownCache({ create: createMarkdownWorker, timers: browserTimers, window }),
    highlight: createHighlightCache({ create: createHighlightWorker, timers: browserTimers }),
    demo: {
      persistent: transport.persistent(),
      history: transport.history,
      reset: () => {
        transport.reset()
        window.location.reload()
      },
    },
  }
}

async function main(): Promise<void> {
  applyTheme(document.documentElement, readPreference(browserStorage()))
  const root = createRoot(document.getElementById('root')!)
  root.render(<LoadingPage label="Loading the review guide" />)
  const files = await loadGuideFiles(new URL('./', window.location.href))
  const loaded = files.ok ? loadReview(files.guide, files.diff) : { ok: false as const, problems: files.problems, total: files.problems.length }
  if (!loaded.ok) {
    root.render(<GuideErrorPage problems={loaded.problems} total={loaded.total} />)
    return
  }
  document.title = `Review: ${loaded.review.guide.title}`
  root.render(
    <StrictMode>
      <ReviewApp environment={environmentFor(loaded.review)} />
    </StrictMode>,
  )
}

void main()
