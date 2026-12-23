// The dedicated highlighter worker (a module worker, never a service worker).
// It owns highlight.js and its lazily imported grammars, so the page's main
// thread never runs a synchronous lexer it cannot stop: the page terminates
// this worker when the deadline after `ready` passes. Its response CSP lists
// only its manifest imports and allows no network connections.
import { serveJobs, type JobScope } from '../preview/worker-host.ts'
import { highlightSource, prepareHighlightLanguage } from './highlight-adapter.ts'
import { decodeHighlightRequest, type HighlightResponse } from './highlight-protocol.ts'

serveJobs(self as unknown as JobScope<HighlightResponse>, decodeHighlightRequest, async (request, reply) => {
  try {
    await prepareHighlightLanguage(request.language)
  } catch {
    reply({ type: 'error', id: request.id, reason: 'grammar-unavailable' })
    return
  }
  reply({ type: 'ready', id: request.id })
  reply(highlightSource(request))
})
