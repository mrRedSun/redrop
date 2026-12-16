// The demo's preview workers: redrop's own Markdown and highlight workers,
// bundled by Vite from their share modules next to the demo page. The
// production page starts the share build's workers at the URLs the server
// names instead (entry.tsx). One worker runs one job and is terminated when
// it ends (share/preview/worker-job.ts).
import type { JobWorker } from '../../share/preview/worker-job.ts'
import type { ReviewWorkers } from '../environment.ts'

export const demoWorkers: ReviewWorkers = {
  markdown: () => new Worker(new URL('../../share/markdown/markdown-worker.ts', import.meta.url), { type: 'module' }) as unknown as JobWorker,
  highlight: () => new Worker(new URL('../../share/code/highlight-worker.ts', import.meta.url), { type: 'module' }) as unknown as JobWorker,
}
