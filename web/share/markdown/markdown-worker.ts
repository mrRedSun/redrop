// The dedicated Markdown worker. It parses with markdown-it (raw HTML off) and
// applies the token bounds; the page terminates it when the deadline after
// `ready` passes. Its HTML is untrusted: the page sanitizes it before any
// insertion. Its response CSP allows no imports or network connections.
import { parseMarkdown } from './parser.ts'
import { decodeMarkdownRequest, type MarkdownResponse } from './protocol.ts'

interface WorkerScope {
  onmessage: ((event: MessageEvent<unknown>) => void) | null
  postMessage(message: MarkdownResponse): void
}

const scope = self as unknown as WorkerScope

scope.onmessage = event => {
  const decoded = decodeMarkdownRequest(event.data)
  if (!decoded.ok) {
    const id = (event.data as { id?: unknown } | null)?.id
    if (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0) scope.postMessage({ type: 'error', id, reason: decoded.reason })
    return
  }
  const { id, source } = decoded.value
  scope.postMessage({ type: 'ready', id })
  const parsed = parseMarkdown(source)
  scope.postMessage(parsed.ok ? { type: 'result', id, html: parsed.html } : { type: 'error', id, reason: parsed.reason })
}
