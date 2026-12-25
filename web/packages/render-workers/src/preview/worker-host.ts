// The worker side of a preview protocol: every preview worker answers its
// one request through serveJobs. A request that does not decode gets an
// error reply when it carries a job id, and no answer otherwise: the page's
// deadline covers it.
import { isJobId, isRecord, type Decoded } from '../codec.ts'
import type { JobReply } from './worker-job.ts'

/** The part of a dedicated worker's global scope a preview worker uses. */
export interface JobScope<M> {
  onmessage: ((event: MessageEvent<unknown>) => void) | null
  postMessage(message: M): void
}

export function serveJobs<Q, R, F>(
  scope: JobScope<JobReply<R, F>>,
  decode: (data: unknown) => Decoded<Q, F>,
  run: (request: Q, reply: (message: JobReply<R, F>) => void) => void | Promise<void>,
): void {
  const reply = (message: JobReply<R, F>) => scope.postMessage(message)
  scope.onmessage = event => {
    const decoded = decode(event.data)
    if (decoded.ok) {
      void run(decoded.value, reply)
      return
    }
    const id = isRecord(event.data) ? event.data.id : undefined
    if (isJobId(id)) reply({ type: 'error', id, reason: decoded.reason })
  }
}
