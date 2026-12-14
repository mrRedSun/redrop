// The review transport over redrop's two endpoints (docs/DESIGN.md "Review
// guides", Endpoints): POST /__redrop/review/state and
// /__redrop/review/events on the review's own origin, JSON in and out, no
// redirects, bounded answers decoded strictly. A busy server or a network
// failure is retried here with backoff, honouring Retry-After; an append is
// safe to repeat because its event id makes it idempotent. Every other
// answer becomes the TransportFailure the session acts on.
import { Result } from 'effect'
import {
  decodeCommittedEvent, decodeStateResponse, type CommittedEvent, type StateResponse,
} from '../contract/events.ts'
import { REVIEW_LIMITS } from '../contract/limits.ts'
import { parseStrictJson } from '../contract/strict-json.ts'
import { TransportError, type AppendRequest, type ReviewTransport, type TransportFailure } from '../responses/transport.ts'
import { readCapped, type Fetch } from './members.ts'

export interface HttpTransportOptions {
  /** The round's version: the shell's, the current one. */
  readonly version: number
  readonly statePath: string
  readonly eventsPath: string
  readonly fetch: Fetch
  /** Resolves after ms, or rejects when signal aborts. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  readonly random: () => number
}

/** Tries per request; the waits between them grow from about 1 s. */
export const ATTEMPTS = 4
const BASE_DELAY_MS = 1000
/** The longest wait a Retry-After can ask for before the reviewer is told instead. */
export const MAX_RETRY_AFTER_MS = 60_000
/** The largest answer read: a full round's projection with its quotes. */
const MAX_ANSWER_BYTES = 8 * 1024 * 1024

export const MESSAGES = Object.freeze({
  retry: 'Could not reach the server. Your responses are kept on this page: retry in a moment.',
  stale: 'Another person or tab changed this review.',
  finished: 'This review is finished or has a newer version. Reload the page to see it.',
  access: 'Your access to this review has ended: the link was revoked or expired, or its password changed. Your drafts stay on this page.',
  gone: 'This review link was revoked, expired or deleted. Your drafts stay on this page.',
  refused: 'The server refused this response.',
  invalid: 'The server sent an answer this page does not understand. Reload the page.',
})

/** What a non-success answer means for the session. */
export function failureOf(status: number, code: string | null): TransportFailure {
  if (status === 409 && code === 'stale_state') return 'stale'
  if (status === 409 && (code === 'finished' || code === 'stale_version')) return 'closed'
  if (status === 403 || status === 404 || status === 405) return 'closed'
  if (status === 429 || status >= 500) return 'retry'
  return 'refused'
}

function messageOf(failure: TransportFailure, status: number, serverMessage: string | null): string {
  switch (failure) {
    case 'retry': return MESSAGES.retry
    case 'stale': return MESSAGES.stale
    case 'closed': return status === 403 ? MESSAGES.access : status === 409 ? MESSAGES.finished : MESSAGES.gone
    case 'refused': return serverMessage ? `${MESSAGES.refused} ${serverMessage}` : MESSAGES.refused
  }
}

/** Retry-After in milliseconds: delay-seconds only, as redrop sends it. */
export function retryAfterMs(header: string | null): number | null {
  return header !== null && /^[0-9]{1,6}$/.test(header) ? Number(header) * 1000 : null
}

/** The wait before try number attempt (1-based) after a retryable failure. */
export function backoffMs(attempt: number, retryAfter: number | null, random: () => number): number {
  if (retryAfter !== null) return Math.min(retryAfter, MAX_RETRY_AFTER_MS)
  const ceiling = BASE_DELAY_MS * 2 ** (attempt - 1)
  return Math.round(ceiling / 2 + (ceiling / 2) * random())
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

async function readJson(response: Response): Promise<unknown> {
  const bytes = await readCapped(response, MAX_ANSWER_BYTES)
  if (!bytes) throw new TransportError(MESSAGES.invalid, 'refused')
  try {
    return parseStrictJson(utf8.decode(bytes), REVIEW_LIMITS.jsonDepth)
  } catch {
    throw new TransportError(MESSAGES.invalid, 'refused')
  }
}

/** The error answer's code and message, when they are short single-line strings. */
async function readError(response: Response): Promise<{ code: string | null; message: string | null }> {
  const body = await readJson(response).catch(() => null)
  const field = (name: string, max: number) => {
    const value = body !== null && typeof body === 'object' ? (body as Record<string, unknown>)[name] : undefined
    return typeof value === 'string' && value.length <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) ? value : null
  }
  return { code: field('error', 64), message: field('message', 300) }
}

export function createHttpTransport(options: HttpTransportOptions): ReviewTransport {
  // One request, tried until it gets an answer that is not retryable.
  async function post(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      let response: Response | null = null
      try {
        response = await options.fetch(path, {
          method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      } catch (error) {
        if (signal.aborted) throw error
      }
      if (response?.ok) return readJson(response)
      const { code, message } = response ? await readError(response) : { code: null, message: null }
      const failure = response ? failureOf(response.status, code) : 'retry'
      const retryAfter = retryAfterMs(response?.headers.get('Retry-After') ?? null)
      if (failure !== 'retry' || attempt >= ATTEMPTS || (retryAfter ?? 0) > MAX_RETRY_AFTER_MS) {
        throw new TransportError(messageOf(failure, response?.status ?? 0, message), failure)
      }
      await options.sleep(backoffMs(attempt, retryAfter, options.random), signal)
    }
  }

  return {
    async load(signal: AbortSignal): Promise<StateResponse> {
      const decoded = decodeStateResponse(await post(options.statePath, { version: options.version }, signal))
      if (Result.isFailure(decoded) || decoded.success.version !== options.version) throw new TransportError(MESSAGES.invalid, 'refused')
      return decoded.success
    },
    async append({ expectedSeq, event }: AppendRequest, signal: AbortSignal): Promise<CommittedEvent> {
      const answer = await post(options.eventsPath, { version: options.version, expectedSeq, event }, signal)
      const decoded = decodeCommittedEvent(answer)
      if (Result.isFailure(decoded) || decoded.success.event.id !== event.id || decoded.success.event.type !== event.type) {
        throw new TransportError(MESSAGES.invalid, 'refused')
      }
      return decoded.success
    },
  }
}

/** A timer that a signal can cancel, for the browser. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * An earlier round's page: the endpoints serve only the current round, so it never asks. It shows
 * the guide read-only, without responses; `superseded` stands for "not this page's to answer".
 */
export function earlierRoundTransport(version: number): ReviewTransport {
  return {
    load: async () => ({ version, state: 'superseded', lastSeq: 0, review: { comments: [], answers: [], verdicts: [], finished: null } }),
    append: async () => {
      throw new TransportError(MESSAGES.finished, 'closed')
    },
  }
}
