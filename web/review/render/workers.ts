// The preview workers the review page starts: redrop's own Markdown and
// highlight workers, bundled by Vite from their share modules. One worker
// runs one job and is terminated when it ends (share/preview/worker-job.ts).
import type { CreateWorker, JobWorker } from '../../share/preview/worker-job.ts'

export const createMarkdownWorker: CreateWorker = () =>
  new Worker(new URL('../../share/markdown/markdown-worker.ts', import.meta.url), { type: 'module' }) as unknown as JobWorker

export const createHighlightWorker: CreateWorker = () =>
  new Worker(new URL('../../share/code/highlight-worker.ts', import.meta.url), { type: 'module' }) as unknown as JobWorker
