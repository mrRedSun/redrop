import { LINE_BREAK } from './lines'
import { isLanguageId, type LanguageId } from './languages'
import { PREVIEW_LIMITS, utf8Bytes } from './policy'

/** Roles map to the `syntax-*` design tokens. The worker never chooses classes or styles. */
export const SYNTAX_ROLES = ['plain', 'keyword', 'string', 'number', 'comment', 'addition', 'deletion'] as const
export type SyntaxRole = typeof SYNTAX_ROLES[number]

export interface TokenSpan {
  readonly role: SyntaxRole
  readonly text: string
}

export interface HighlightRequest {
  readonly type: 'highlight'
  readonly id: number
  readonly language: LanguageId
  readonly source: string
}

export const HIGHLIGHT_FAILURES = [
  'invalid-request',
  'unsupported-language',
  'file-too-large',
  'line-too-large',
  'too-many-spans',
  'invalid-output',
  'lexer-failed',
  'grammar-unavailable',
] as const
export type HighlightFailure = typeof HIGHLIGHT_FAILURES[number]

/**
 * The worker answers a request with `ready` once its grammar is loaded, then with the result.
 * The caller's execution deadline starts at `ready`, so loading never counts against it.
 */
export type HighlightResponse =
  | { readonly type: 'ready'; readonly id: number }
  | { readonly type: 'result'; readonly id: number; readonly spans: readonly TokenSpan[] }
  | { readonly type: 'error'; readonly id: number; readonly reason: HighlightFailure }

export type CodecResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: HighlightFailure }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJobId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isSyntaxRole(value: unknown): value is SyntaxRole {
  return SYNTAX_ROLES.some(role => role === value)
}

function isHighlightFailure(value: unknown): value is HighlightFailure {
  return HIGHLIGHT_FAILURES.some(failure => failure === value)
}

/** The size reason a source must not be highlighted, or null when every bound holds. */
export function highlightInputFailure(source: string): HighlightFailure | null {
  // A UTF-16 length never exceeds the UTF-8 length, so this skips encoding huge inputs.
  if (source.length > PREVIEW_LIMITS.highlightBytes || utf8Bytes(source) > PREVIEW_LIMITS.highlightBytes) {
    return 'file-too-large'
  }
  for (const line of source.split(LINE_BREAK)) {
    if (utf8Bytes(line) > PREVIEW_LIMITS.highlightLineBytes) return 'line-too-large'
  }
  return null
}

/** Validate an untrusted message. Only the known fields are copied into the result. */
export function decodeHighlightRequest(value: unknown): CodecResult<HighlightRequest> {
  if (!isRecord(value) || value.type !== 'highlight' || !isJobId(value.id) || typeof value.source !== 'string') {
    return { ok: false, reason: 'invalid-request' }
  }
  if (!isLanguageId(value.language)) return { ok: false, reason: 'unsupported-language' }
  const failure = highlightInputFailure(value.source)
  if (failure) return { ok: false, reason: failure }
  return { ok: true, value: { type: 'highlight', id: value.id, language: value.language, source: value.source } }
}

/** Check shape, bounds and exact source fidelity before any span reaches a renderer. */
export function verifyTokenSpans(value: unknown, source: string): CodecResult<readonly TokenSpan[]> {
  const failure = highlightInputFailure(source)
  if (failure) return { ok: false, reason: failure }
  if (!Array.isArray(value)) return { ok: false, reason: 'invalid-output' }
  if (value.length > PREVIEW_LIMITS.highlightSpans) return { ok: false, reason: 'too-many-spans' }
  const spans: TokenSpan[] = []
  let offset = 0
  for (const span of value) {
    if (!isRecord(span) || typeof span.text !== 'string' || span.text.length === 0 || !isSyntaxRole(span.role)) {
      return { ok: false, reason: 'invalid-output' }
    }
    if (!source.startsWith(span.text, offset)) return { ok: false, reason: 'invalid-output' }
    offset += span.text.length
    spans.push({ role: span.role, text: span.text })
  }
  return offset === source.length ? { ok: true, value: spans } : { ok: false, reason: 'invalid-output' }
}

/** Validate an untrusted worker reply to `request`. Stale or mismatched job ids are rejected. */
export function decodeHighlightResponse(value: unknown, request: HighlightRequest): CodecResult<HighlightResponse> {
  if (!isRecord(value) || value.id !== request.id) return { ok: false, reason: 'invalid-output' }
  if (value.type === 'ready') return { ok: true, value: { type: 'ready', id: request.id } }
  if (value.type === 'error' && isHighlightFailure(value.reason)) {
    return { ok: true, value: { type: 'error', id: request.id, reason: value.reason } }
  }
  if (value.type !== 'result') return { ok: false, reason: 'invalid-output' }
  const spans = verifyTokenSpans(value.spans, request.source)
  return spans.ok ? { ok: true, value: { type: 'result', id: request.id, spans: spans.value } } : spans
}

/** Encoders emit only the known structured-clone fields and throw on a programming error. */
export function encodeHighlightRequest(request: HighlightRequest): HighlightRequest {
  const checked = decodeHighlightRequest(request)
  if (!checked.ok) throw new TypeError(`Invalid highlight request: ${checked.reason}`)
  return checked.value
}

export function encodeHighlightResponse(response: HighlightResponse, request: HighlightRequest): HighlightResponse {
  const checked = decodeHighlightResponse(response, request)
  if (!checked.ok) throw new TypeError(`Invalid highlight response: ${checked.reason}`)
  return checked.value
}
