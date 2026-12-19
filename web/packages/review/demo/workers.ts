// The demo's preview workers: redrop's own Markdown and highlight workers,
// bundled by Vite from their share modules next to the demo page. The
// production page starts the share build's workers at the URLs the server
// names instead (entry.tsx). One worker runs one job and is terminated when
// it ends (share/preview/worker-job.ts).
import type { JobWorker } from '@redrop/render-workers/preview/worker-job'
import type { ReviewWorkers } from '../src/environment.ts'

export const demoWorkers: ReviewWorkers = {
  markdown: () => new Worker(new URL('../../render-workers/src/markdown/markdown-worker.ts', import.meta.url), { type: 'module' }) as unknown as JobWorker,
  highlight: () => new Worker(new URL('../../render-workers/src/code/highlight-worker.ts', import.meta.url), { type: 'module' }) as unknown as JobWorker,
}
