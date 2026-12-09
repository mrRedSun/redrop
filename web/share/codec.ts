// Small decoders shared by every share module that reads untrusted values:
// page attributes, server JSON and worker messages. Each accepts the exact
// form redrop produces and nothing a browser would reinterpret.
import { hasUnsafeUrlCharacter } from './url-safety.ts'

/** A decoded value, or the reason it was refused. */
export type Decoded<T, F> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: F }

/** The longest URL a share page accepts from its server. */
const MAX_URL = 8192

/** A strong ETag as Go renders it: a quoted lower-case SHA-256. */
const ETAG = /^"[0-9a-f]{64}"$/

/** A count as Go renders it: a decimal integer, no sign, exponent or leading zero. */
const COUNT = /^(0|[1-9][0-9]{0,15})$/

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A worker job's id: a non-negative safe integer. */
export function isJobId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** An origin-relative URL under prefix, with one leading slash and nothing a browser would reinterpret. */
export function isLocalURL(value: unknown, prefix = '/'): value is string {
  return typeof value === 'string' && value.length <= MAX_URL && value.startsWith(prefix) && value.startsWith('/') &&
    !value.startsWith('//') && !/\s/.test(value) && !hasUnsafeUrlCharacter(value)
}

export function isETag(value: unknown): value is string {
  return typeof value === 'string' && ETAG.test(value)
}

/** A byte or item count attribute, or null. */
export function decodeCount(raw: string | null): number | null {
  if (raw === null || !COUNT.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) ? value : null
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/**
 * Whether text encodes to at most max UTF-8 bytes. A UTF-16 length never
 * exceeds the UTF-8 length, so oversized text is refused without encoding it.
 */
export function fitsUtf8(text: string, max: number): boolean {
  return text.length <= max && utf8Bytes(text) <= max
}
