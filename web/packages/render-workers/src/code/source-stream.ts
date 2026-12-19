// Load a file's text from the gated source endpoint, for one user action.
// The request carries the snapshot's ETag as an exact precondition, so bytes
// of another version are never appended. The body is decoded as a stream
// with a fatal UTF-8 decoder (multibyte sequences may split across chunks),
// and reading stops at the preview cap, on cancellation or on timeout.
import { isETag } from '../codec.ts'
import type { Timers } from '../lifecycle.ts'
import { isSourceURL } from '../routes.ts'
import { LINE_BREAK } from './lines.ts'
import { PREVIEW_LIMITS } from '@redrop/design/preview-policy'

export type SourceResult =
  /** The whole file: its bytes equal the stored size. */
  | { readonly kind: 'complete'; readonly text: string }
  /** A prefix ending at a preview cap; offer raw/download for the rest. */
  | { readonly kind: 'capped'; readonly text: string }
  | { readonly kind: 'changed' | 'binary' | 'unavailable' | 'timeout' | 'cancelled' | 'offline' }

export interface SourceRequest {
  readonly url: string
  readonly etag: string
  /** The stored size the page was rendered with. */
  readonly size: number
  /** Bytes and lines to read at most: the enhanced cap, or less (Markdown). */
  readonly maxBytes?: number
  readonly maxLines?: number
}

export interface SourceOptions {
  readonly fetch: typeof fetch
  readonly timers: Timers
  readonly signal?: AbortSignal
}

/** What the page says when loading a file's source stopped short. */
export function sourceMessage(result: SourceResult): string {
  switch (result.kind) {
    case 'changed': return 'This file changed after the page loaded. Reload the page to see the current version.'
    case 'binary': return 'The rest of this file is not text: it is binary or not valid UTF-8. Download it instead.'
    case 'timeout': return 'Loading took too long and was stopped. Try again, or download the file.'
    case 'offline': return 'The file could not be loaded. Check your connection and try again.'
    case 'unavailable': return 'This file is no longer available here. Reload the page.'
    default: return ''
  }
}

export function isSourceRequest(request: SourceRequest): boolean {
  return isSourceURL(request.url) && isETag(request.etag) && Number.isSafeInteger(request.size) && request.size >= 0
}

/**
 * Counts display lines of streamed text incrementally, the way the server
 * does: CRLF, CR and LF end a line (a CRLF split across chunks once), and a
 * final break adds no line.
 */
class LineCounter {
  #breaks = 0
  #afterCR = false
  #open = false // text since the last break

  add(piece: string): void {
    for (let index = 0; index < piece.length; index++) {
      const code = piece.charCodeAt(index)
      if (code === 13) {
        this.#breaks++
        this.#afterCR = true
        this.#open = false
      } else if (code === 10) {
        if (!this.#afterCR) this.#breaks++
        this.#afterCR = false
        this.#open = false
      } else {
        this.#afterCR = false
        this.#open = true
      }
    }
  }

  get lines(): number {
    return this.#breaks + (this.#open ? 1 : 0)
  }
}

/** Cut text after `lines` complete lines (keeping their breaks). */
function firstLines(text: string, lines: number): string {
  const pattern = new RegExp(LINE_BREAK, 'g')
  let seen = 0
  for (const match of text.matchAll(pattern)) {
    if (++seen === lines) return text.slice(0, match.index + match[0].length)
  }
  return text
}

export async function loadSource(request: SourceRequest, options: SourceOptions): Promise<SourceResult> {
  if (!isSourceRequest(request)) return { kind: 'unavailable' }
  const maxBytes = Math.min(request.maxBytes ?? PREVIEW_LIMITS.enhancedBytes, PREVIEW_LIMITS.enhancedBytes)
  const maxLines = Math.min(request.maxLines ?? PREVIEW_LIMITS.enhancedLines, PREVIEW_LIMITS.enhancedLines)
  const controller = new AbortController()
  let timedOut = false
  const timer = options.timers.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, PREVIEW_LIMITS.sourceFetchMs)
  const cancel = () => controller.abort()
  options.signal?.addEventListener('abort', cancel)
  if (options.signal?.aborted) controller.abort()
  try {
    const response = await options.fetch(request.url, {
      headers: { 'If-Match': request.etag },
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    })
    if (response.status === 412) return { kind: 'changed' }
    if (response.status === 415) return { kind: 'binary' }
    const type = response.headers.get('Content-Type') ?? ''
    if (!response.ok || !type.toLowerCase().startsWith('text/plain') || !response.body) return { kind: 'unavailable' }
    return await readBody(response.body, request.size, maxBytes, maxLines)
  } catch {
    if (timedOut) return { kind: 'timeout' }
    if (controller.signal.aborted) return { kind: 'cancelled' }
    // A network failure, or a body the server aborted (a binary tail or a read error).
    return { kind: 'offline' }
  } finally {
    options.timers.clearTimeout(timer)
    options.signal?.removeEventListener('abort', cancel)
    controller.abort()
  }
}

async function readBody(body: ReadableStream<Uint8Array>, size: number, maxBytes: number, maxLines: number): Promise<SourceResult> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  // A fatal decoder throws on invalid UTF-8: the file is not shown as text.
  const decode = (value?: Uint8Array): string | null => {
    try {
      return value ? decoder.decode(value, { stream: true }) : decoder.decode()
    } catch {
      return null
    }
  }
  const counter = new LineCounter()
  let text = ''
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) return { kind: 'capped', text: firstLines(text, maxLines) }
      const piece = decode(value)
      if (piece === null || piece.includes('\0')) return { kind: 'binary' }
      text += piece
      counter.add(piece)
      if (counter.lines > maxLines) return { kind: 'capped', text: firstLines(text, maxLines) }
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
  const tail = decode()
  if (tail === null || tail.includes('\0')) return { kind: 'binary' }
  text += tail
  return bytes === size ? { kind: 'complete', text } : { kind: 'capped', text }
}
