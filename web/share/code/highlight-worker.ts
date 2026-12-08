// The dedicated highlighter worker (a module worker, never a service worker).
// It owns highlight.js and its lazily imported grammars, so the page's main
// thread never runs a synchronous lexer it cannot stop: the page terminates
// this worker when the deadline after `ready` passes. Its response CSP lists
// only its manifest imports and allows no network connections.
import { highlightSource, prepareHighlightLanguage } from './highlight-adapter.ts'
import { decodeHighlightRequest, type HighlightResponse } from './highlight-protocol.ts'

interface WorkerScope {
  onmessage: ((event: MessageEvent<unknown>) => void) | null
  postMessage(message: HighlightResponse): void
}

const scope = self as unknown as WorkerScope

// handle answers one request. Requests that do not decode, including one
// whose id is not a job id, get no answer: the page's deadline covers them.
async function handle(data: unknown): Promise<void> {
  const decoded = decodeHighlightRequest(data)
  if (!decoded.ok) {
    const id = (data as { id?: unknown } | null)?.id
    if (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0) scope.postMessage({ type: 'error', id, reason: decoded.reason })
    return
  }
  const request = decoded.value
  try {
    await prepareHighlightLanguage(request.language)
  } catch {
    scope.postMessage({ type: 'error', id: request.id, reason: 'grammar-unavailable' })
    return
  }
  scope.postMessage({ type: 'ready', id: request.id })
  scope.postMessage(highlightSource(request))
}

scope.onmessage = event => { void handle(event.data) }
