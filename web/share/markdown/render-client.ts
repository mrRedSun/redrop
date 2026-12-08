// The page side of the Markdown preview, loaded lazily by the browse entry:
// one bounded job in the Markdown worker, then sanitizing at the insertion
// boundary. On any failure the caller keeps the escaped source visible and
// never falls back to unsanitized HTML.
import type { WindowLike } from 'dompurify'
import { PREVIEW_LIMITS, utf8Bytes } from '../code/policy.ts'
import { runWorkerJob, type CreateWorker, type JobMessage } from '../code/worker-job.ts'
import type { Timers } from '../lifecycle.ts'
import { decodeMarkdownResponse, type MarkdownFailure, type MarkdownRequest } from './protocol.ts'
import { sanitizeMarkdown, type MarkdownSanitizeContext } from './sanitize.ts'

export type RenderOutcome =
  | { readonly ok: true; readonly fragment: DocumentFragment }
  | { readonly ok: false; readonly reason: string }

export interface RenderOptions {
  readonly create: CreateWorker
  readonly timers: Timers
  readonly window: WindowLike
  readonly context: MarkdownSanitizeContext
  readonly signal?: AbortSignal
}

let nextJob = 1

export async function renderMarkdown(source: string, options: RenderOptions): Promise<RenderOutcome> {
  if (source.length > PREVIEW_LIMITS.markdownBytes || utf8Bytes(source) > PREVIEW_LIMITS.markdownBytes) {
    return { ok: false, reason: 'source-too-large' }
  }
  const request: MarkdownRequest = { type: 'markdown', id: nextJob++, source }
  type Parsed = { html: string } | { failure: MarkdownFailure }
  const decode = (message: unknown): JobMessage<Parsed> => {
    const reply = decodeMarkdownResponse(message, request)
    if (!reply.ok) return { kind: 'invalid' }
    switch (reply.value.type) {
      case 'ready': return { kind: 'ready' }
      case 'result': return { kind: 'done', value: { html: reply.value.html } }
      case 'error': return { kind: 'done', value: { failure: reply.value.reason } }
    }
  }
  const job = await runWorkerJob({
    create: options.create, request, decode,
    startMs: PREVIEW_LIMITS.workerStartMs, deadlineMs: PREVIEW_LIMITS.markdownDeadlineMs,
    timers: options.timers, signal: options.signal,
  })
  if (!job.ok) return { ok: false, reason: job.reason }
  if ('failure' in job.value) return { ok: false, reason: job.value.failure }
  const sanitized = sanitizeMarkdown(job.value.html, options.window, options.context)
  return sanitized.ok ? { ok: true, fragment: sanitized.fragment } : { ok: false, reason: sanitized.reason }
}

/** Show a sanitized fragment in its slot, adopted into the page document. */
export function showRendered(slot: HTMLElement, fragment: DocumentFragment): void {
  slot.replaceChildren(slot.ownerDocument.adoptNode(fragment))
  slot.hidden = false
}
