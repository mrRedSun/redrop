// The dedicated Markdown worker. It parses with markdown-it (raw HTML off) and
// applies the token bounds; the page terminates it when the deadline after
// `ready` passes. Its HTML is untrusted: the page sanitizes it before any
// insertion. Its response CSP lists only its manifest imports and allows no
// network connections.
import { serveJobs, type JobScope } from '../preview/worker-host.ts'
import { parseMarkdown } from './parser.ts'
import { decodeMarkdownRequest, type MarkdownResponse } from './protocol.ts'

serveJobs(self as unknown as JobScope<MarkdownResponse>, decodeMarkdownRequest, ({ id, source }, reply) => {
  reply({ type: 'ready', id })
  const parsed = parseMarkdown(source)
  reply(parsed.ok ? { type: 'result', id, html: parsed.html } : { type: 'error', id, reason: parsed.reason })
})
