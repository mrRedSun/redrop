// A loaded guide's environment: the session over a transport, started, and
// the render caches over the preview workers. The review page (mount.tsx)
// and an embedded tour (ui/review-embed.tsx, on the content apex's landing
// page) build theirs here, so an embed needs none of the page around it.
import { browserTimers } from '@redrop/render-workers/lifecycle'
import type { CreateWorker } from '@redrop/render-workers/preview/worker-job'
import type { ReviewModel } from './guide/model.ts'
import type { DemoControls, EarlierRound, ReviewEnvironment } from './hooks/review-context.ts'
import { createHighlightCache } from './render/highlight.ts'
import { createMarkdownCache } from './render/markdown.ts'
import { browserEventEnvironment } from './responses/environment.ts'
import { ReviewSession } from './responses/session.ts'
import type { ReviewTransport } from './responses/transport.ts'

export interface ReviewWorkers {
  readonly highlight: CreateWorker
  readonly markdown: CreateWorker
}

/**
 * The environment for a loaded guide: a session over transport, started, and the render caches
 * over the preview workers. The review page and an embedded tour (ui/review-embed.tsx) share it.
 */
export function createReviewEnvironment(
  review: ReviewModel,
  transport: ReviewTransport,
  workers: ReviewWorkers,
  demo: DemoControls | null,
  earlier: EarlierRound | null,
): ReviewEnvironment {
  const session = new ReviewSession(review, transport, browserEventEnvironment)
  void session.start()
  return {
    review,
    session,
    markdown: createMarkdownCache({ create: workers.markdown, timers: browserTimers, window }),
    highlight: createHighlightCache({ create: workers.highlight, timers: browserTimers }),
    demo,
    earlier,
  }
}
