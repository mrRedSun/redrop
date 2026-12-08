// Messages between the page and the Markdown worker. Both directions are
// untrusted: decoders copy only known fields and reject anything else.
import { PREVIEW_LIMITS, utf8Bytes } from '../code/policy.ts'

export const MARKDOWN_FAILURES = ['invalid-request', 'source-too-large', 'too-many-nodes', 'parse-failed'] as const
export type MarkdownFailure = typeof MARKDOWN_FAILURES[number]

export interface MarkdownRequest {
  readonly type: 'markdown'
  readonly id: number
  readonly source: string
}

/** `ready` precedes the result; the page's job deadline starts there. */
export type MarkdownResponse =
  | { readonly type: 'ready'; readonly id: number }
  | { readonly type: 'result'; readonly id: number; readonly html: string }
  | { readonly type: 'error'; readonly id: number; readonly reason: MarkdownFailure }

export type MarkdownCodecResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: MarkdownFailure }

/** Worker output is bounded before the sanitizer parses it; sanitizeMarkdown checks again. */
export const MAX_MARKDOWN_HTML = PREVIEW_LIMITS.markdownBytes * 32

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJobId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function decodeMarkdownRequest(value: unknown): MarkdownCodecResult<MarkdownRequest> {
  if (!isRecord(value) || value.type !== 'markdown' || !isJobId(value.id) || typeof value.source !== 'string') {
    return { ok: false, reason: 'invalid-request' }
  }
  if (value.source.length > PREVIEW_LIMITS.markdownBytes || utf8Bytes(value.source) > PREVIEW_LIMITS.markdownBytes) {
    return { ok: false, reason: 'source-too-large' }
  }
  return { ok: true, value: { type: 'markdown', id: value.id, source: value.source } }
}

/** A reply to `request`, or a failure for a stale id, an unknown shape or oversized HTML. */
export function decodeMarkdownResponse(value: unknown, request: MarkdownRequest): MarkdownCodecResult<MarkdownResponse> {
  if (!isRecord(value) || value.id !== request.id) return { ok: false, reason: 'invalid-request' }
  switch (value.type) {
    case 'ready':
      return { ok: true, value: { type: 'ready', id: request.id } }
    case 'result':
      if (typeof value.html !== 'string' || value.html.length > MAX_MARKDOWN_HTML) return { ok: false, reason: 'too-many-nodes' }
      return { ok: true, value: { type: 'result', id: request.id, html: value.html } }
    case 'error':
      if (MARKDOWN_FAILURES.some(reason => reason === value.reason)) {
        return { ok: true, value: { type: 'error', id: request.id, reason: value.reason as MarkdownFailure } }
      }
  }
  return { ok: false, reason: 'invalid-request' }
}
