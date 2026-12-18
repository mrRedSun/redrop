// The page side of the Markdown preview, loaded lazily by the browse entry:
// one bounded job in the Markdown worker, then sanitizing at the insertion
// boundary. On any failure the caller keeps the escaped source visible and
// never falls back to unsanitized HTML.
import type { WindowLike } from 'dompurify'
import { fitsUtf8 } from '../codec.ts'
import type { Timers } from '../lifecycle.ts'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'
import { nextJobId, runProtocolJob, type CreateWorker } from '../preview/worker-job.ts'
import { decodeMarkdownResponse } from './protocol.ts'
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

export async function renderMarkdown(source: string, options: RenderOptions): Promise<RenderOutcome> {
  if (!fitsUtf8(source, PREVIEW_LIMITS.markdownBytes)) return { ok: false, reason: 'source-too-large' }
  const job = await runProtocolJob({
    create: options.create,
    request: { type: 'markdown', id: nextJobId(), source },
    decode: decodeMarkdownResponse,
    deadlineMs: PREVIEW_LIMITS.markdownDeadlineMs,
    timers: options.timers,
    signal: options.signal,
  })
  if (!job.ok) return job
  const sanitized = sanitizeMarkdown(job.value.html, options.window, options.context)
  return sanitized.ok ? { ok: true, fragment: sanitized.fragment } : { ok: false, reason: sanitized.reason }
}

/** Show a sanitized fragment in its slot, adopted into the page document. */
export function showRendered(slot: HTMLElement, fragment: DocumentFragment): void {
  slot.replaceChildren(slot.ownerDocument.adoptNode(fragment))
  slot.hidden = false
}
