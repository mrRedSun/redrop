// Preview workers for the embedded review tour that answer from the
// generated replies (replies.gen.json) instead of running a parser. Each
// one speaks the workers' protocol: `ready`, then the result for the
// request's source, or an error for a source the fixture does not cover,
// which the tour shows as plain text. The page still checks every reply
// as it would a real worker's: render-client.ts sanitizes the HTML and
// highlight-protocol.ts verifies the spans against the source.
import type { CreateWorker, JobWorker } from '@redrop/render-workers/preview/worker-job'
import type { ReviewWorkers } from '@redrop/review/environment'
import type { Replies } from './fixtures.ts'

type Answer = (request: Record<string, unknown>) => Record<string, unknown>

function replyingWorker(answer: Answer): CreateWorker {
  return () => {
    let closed = false
    const worker: JobWorker = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      terminate: () => { closed = true },
      postMessage(message) {
        const request = message as Record<string, unknown>
        const send = (data: Record<string, unknown>) => {
          if (!closed) worker.onmessage?.({ data } as MessageEvent<unknown>)
        }
        // Asynchronous, as a real worker answers.
        queueMicrotask(() => {
          send({ type: 'ready', id: request.id })
          send(answer(request))
        })
      },
    }
    return worker
  }
}

export function fixtureWorkers(replies: Replies): ReviewWorkers {
  const html = new Map(replies.markdown.map(entry => [entry.source, entry.html]))
  const spans = new Map(replies.highlight.map(entry => [`${entry.language}\n${entry.source}`, entry.spans]))
  return {
    markdown: replyingWorker(request => {
      const found = typeof request.source === 'string' ? html.get(request.source) : undefined
      return found === undefined ? { type: 'error', id: request.id, reason: 'parse-failed' } : { type: 'result', id: request.id, html: found }
    }),
    highlight: replyingWorker(request => {
      const found = spans.get(`${String(request.language)}\n${String(request.source)}`)
      return found === undefined ? { type: 'error', id: request.id, reason: 'grammar-unavailable' } : { type: 'result', id: request.id, spans: found }
    }),
  }
}
