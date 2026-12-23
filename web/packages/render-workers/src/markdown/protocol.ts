// Messages between the page and the Markdown worker. Both directions are
// untrusted: decoders copy only known fields and reject anything else.
import { fitsUtf8, isJobId, isRecord, type Decoded } from '../codec.ts'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'
import type { JobReply } from '../preview/worker-job.ts'

export const MARKDOWN_FAILURES = ['invalid-request', 'source-too-large', 'too-many-nodes', 'output-too-large', 'parse-failed'] as const
export type MarkdownFailure = typeof MARKDOWN_FAILURES[number]

export interface MarkdownRequest {
  readonly type: 'markdown'
  readonly id: number
  readonly source: string
}

/** `ready` precedes the result; the page's job deadline starts there. */
export type MarkdownResponse = JobReply<{ readonly html: string }, MarkdownFailure>

export type MarkdownCodecResult<T> = Decoded<T, MarkdownFailure>

/**
 * The most HTML, in UTF-16 code units, a source of `sourceLength` code units may render to. One
 * long reference URL repeated by many short references amplifies a small source, so the output
 * is bounded by the actual source, not only by the source cap.
 */
export function markdownHtmlBudget(sourceLength: number): number {
  return PREVIEW_LIMITS.markdownHtmlPerSource * sourceLength + PREVIEW_LIMITS.markdownHtmlSlack
}

/** The budget of the largest source that is rendered: an absolute bound on any worker output. */
export const MAX_MARKDOWN_HTML = markdownHtmlBudget(PREVIEW_LIMITS.markdownBytes)

export function decodeMarkdownRequest(value: unknown): MarkdownCodecResult<MarkdownRequest> {
  if (!isRecord(value) || value.type !== 'markdown' || !isJobId(value.id) || typeof value.source !== 'string') {
    return { ok: false, reason: 'invalid-request' }
  }
  if (!fitsUtf8(value.source, PREVIEW_LIMITS.markdownBytes)) return { ok: false, reason: 'source-too-large' }
  return { ok: true, value: { type: 'markdown', id: value.id, source: value.source } }
}

/** A reply to `request`, or a failure for a stale id, an unknown shape or HTML over the request's budget. */
export function decodeMarkdownResponse(value: unknown, request: MarkdownRequest): MarkdownCodecResult<MarkdownResponse> {
  if (!isRecord(value) || value.id !== request.id) return { ok: false, reason: 'invalid-request' }
  switch (value.type) {
    case 'ready':
      return { ok: true, value: { type: 'ready', id: request.id } }
    case 'result':
      if (typeof value.html !== 'string') return { ok: false, reason: 'invalid-request' }
      if (value.html.length > markdownHtmlBudget(request.source.length)) return { ok: false, reason: 'output-too-large' }
      return { ok: true, value: { type: 'result', id: request.id, html: value.html } }
    case 'error':
      if (MARKDOWN_FAILURES.some(reason => reason === value.reason)) {
        return { ok: true, value: { type: 'error', id: request.id, reason: value.reason as MarkdownFailure } }
      }
  }
  return { ok: false, reason: 'invalid-request' }
}
