// The demo entry: the sample guide next to this page, responses kept by the
// demo transport in this browser, and the Agent view. The production page
// is entry.tsx, served by redrop on a review's link.
import { createDemoTransport, browserStorage } from './demo-transport.ts'
import { loadGuideFiles } from './load-sample.ts'
import { demoWorkers } from './workers.ts'
import type { ReviewModel } from '../src/guide/model.ts'
import { mountReview } from '../src/mount.tsx'
import '../styles/review.css'

/** Responses are kept per guide revision: the diff it reviews and when it was written. */
function guideKey(review: ReviewModel): string {
  return `${review.guide.diffSha256}@${review.guide.generatedAt}`
}

function connect(review: ReviewModel) {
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
  return {
    transport,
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

void mountReview({
  container: document.getElementById('root')!,
  loadFiles: () => loadGuideFiles(new URL('./', window.location.href)),
  workers: demoWorkers,
  connect,
})
