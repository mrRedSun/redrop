// Viewer feedback transport (DESIGN.md "Viewer feedback"). It posts to the
// reserved same-origin endpoint only, with a timeout, and decodes the small
// response with a size bound. It never reads or writes the artifact.
import type { Timers } from '@redrop/render-workers/lifecycle'
import { PATHS } from '@redrop/render-workers/routes'

const FEEDBACK_TIMEOUT_MS = 15_000

// The server's answers are short JSON objects; a larger body is not one.
const MAX_RESPONSE_CHARS = 4096
// A server message is shown as one status line.
const MAX_MESSAGE_CHARS = 300

// TextQuote is a W3C TextQuoteSelector in code points, bounded by the
// selection adapter (feedback/quote.ts) to the server's limits.
export interface TextQuote {
  exact: string
  prefix: string
  suffix: string
}

export interface FeedbackPost {
  body: string
  name: string
  version: number // the version on screen
  page: string // path, query and fragment as the address bar shows it
  quote: TextQuote | null
}

export type FeedbackResult =
  | { kind: 'sent' }
  | { kind: 'refused'; message: string | null } // the server answered with an error
  | { kind: 'unavailable' } // an answer that is not the endpoint's JSON
  | { kind: 'offline' }
  | { kind: 'timeout' }
  | { kind: 'cancelled' } // the page disposed the form

// encodeFeedback is the request body. Fields are listed explicitly so no
// other property of a caller's object can reach the server.
export function encodeFeedback(post: FeedbackPost): string {
  const body: Record<string, unknown> = { body: post.body, name: post.name, version: post.version, page: post.page }
  if (post.quote) body.quote = { exact: post.quote.exact, prefix: post.quote.prefix, suffix: post.quote.suffix }
  return JSON.stringify(body)
}

// decodeErrorMessage returns the server's message from an error answer,
// null for JSON without one, or undefined when the body is not its JSON.
export function decodeErrorMessage(text: string): string | null | undefined {
  if (text.length > MAX_RESPONSE_CHARS) return undefined
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null) return null
  const message = (value as { message?: unknown }).message
  return typeof message === 'string' ? message.slice(0, MAX_MESSAGE_CHARS) : null
}

export interface FeedbackTransport {
  fetch: typeof fetch
  timers: Timers
  signal: AbortSignal // aborted when the form is disposed
}

export async function postFeedback(post: FeedbackPost, transport: FeedbackTransport): Promise<FeedbackResult> {
  if (transport.signal.aborted) return { kind: 'cancelled' }
  const controller = new AbortController()
  let timedOut = false
  const timer = transport.timers.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, FEEDBACK_TIMEOUT_MS)
  const cancel = () => controller.abort()
  transport.signal.addEventListener('abort', cancel)
  const failure = (): FeedbackResult => {
    if (transport.signal.aborted) return { kind: 'cancelled' }
    return timedOut ? { kind: 'timeout' } : { kind: 'offline' }
  }
  try {
    let response: Response
    try {
      response = await transport.fetch(PATHS.feedback, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error', // the endpoint never redirects
        headers: { 'Content-Type': 'application/json' },
        body: encodeFeedback(post),
        signal: controller.signal,
      })
    } catch {
      return failure()
    }
    if (response.status === 201) return { kind: 'sent' }
    let text: string
    try {
      text = await response.text()
    } catch {
      return controller.signal.aborted ? failure() : { kind: 'unavailable' }
    }
    const message = decodeErrorMessage(text)
    return message === undefined ? { kind: 'unavailable' } : { kind: 'refused', message }
  } finally {
    transport.timers.clearTimeout(timer)
    transport.signal.removeEventListener('abort', cancel)
  }
}
