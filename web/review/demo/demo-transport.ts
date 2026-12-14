// The demo's stand-in for redrop's review endpoints. It behaves like the
// server (internal/sharing's review rounds): it keeps the committed log,
// assigns sequence numbers and times, derives line comment quotes from the
// diff, replays an event id it has already committed, refuses a stale
// expectedSeq and anything after the finish. The log persists in this
// browser's localStorage, with simulated latency and an occasional failure
// so every save state can be seen. Storage that throws (a private window,
// blocked site data) degrades to memory for this page load.
import { Result } from 'effect'
import {
  decodeCommittedEvent, type CommittedEvent, type ReviewEvent, type ReviewEventRequest, type ReviewProjection,
} from '../contract/events.ts'
import { findFile, quoteLines } from '../guide/anchors.ts'
import type { ReviewModel } from '../guide/model.ts'
import { applyEvent, emptyReviewState, type ReviewState } from '../responses/state.ts'
import { TransportError, type ReviewTransport } from '../responses/transport.ts'

/** The part of Storage the demo uses. */
export interface DemoStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface DemoTransportOptions {
  readonly review: ReviewModel
  /** Distinguishes guides; part of the storage key. */
  readonly guideKey: string
  /** Null when the page cannot reach storage at all. */
  readonly storage: DemoStorage | null
  readonly random: () => number
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => string
  /** Chance in [0, 1] that an append fails before reaching the "server". */
  readonly failureRate: number
  readonly minLatencyMs: number
  readonly maxLatencyMs: number
}

export interface DemoTransport extends ReviewTransport {
  /** Forget this guide's stored responses. */
  reset(): void
  /** Whether responses survive a reload (storage works). */
  readonly persistent: () => boolean
  /** The committed log: what `redrop review wait --json` would print. */
  readonly history: () => readonly CommittedEvent[]
}

const KEY_PREFIX = 'redrop.review-demo.v2:'

/** The projection the server would return for a log. */
export function projectionOf(review: ReviewModel, log: readonly CommittedEvent[]): ReviewProjection {
  const state = log.reduce<ReviewState>((current, entry) => applyEvent(current, entry.event), emptyReviewState)
  const order = review.stops.flatMap(stop => [stop.stop.id, ...stop.stop.questions.map(question => question.id)])
  const at = new Map<string, string>()
  for (const { event } of log) {
    if (event.type === 'verdict.set') at.set(`v:${event.stopId}`, event.at)
    if (event.type === 'answer.set') at.set(`a:${event.questionId}`, event.at)
  }
  return {
    comments: [...state.comments.values()].map(comment => ({
      commentId: comment.id, stopId: comment.stopId, target: comment.target, ...(comment.quote ? { quote: comment.quote } : {}),
      body: comment.body, createdAt: comment.createdAt, editedAt: comment.editedAt,
    })),
    answers: [...state.answers.values()].sort((a, b) => order.indexOf(a.questionId) - order.indexOf(b.questionId))
      .map(answer => ({ stopId: answer.stopId, questionId: answer.questionId, optionId: answer.optionId, body: answer.body, at: answer.at })),
    verdicts: [...state.verdicts].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
      .map(([stopId, verdict]) => ({ stopId, verdict, at: at.get(`v:${stopId}`) ?? '' })),
    finished: state.finished,
  }
}

/** JSON with sorted keys, so equal content compares equal whatever the key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
}

/** The server replays an id only for the same request; it compares content, not bytes. */
function sameRequest(committed: ReviewEvent, request: ReviewEventRequest): boolean {
  const rest = Object.fromEntries(Object.entries(committed).filter(([key]) => key !== 'at' && key !== 'quote'))
  return canonical(rest) === canonical(request)
}

export function createDemoTransport(options: DemoTransportOptions): DemoTransport {
  const key = KEY_PREFIX + options.guideKey
  let memory: CommittedEvent[] = []
  let persistent = options.storage !== null

  const read = (): CommittedEvent[] => {
    if (!persistent) return memory
    try {
      const raw = options.storage!.getItem(key)
      if (raw === null) return memory
      const value: unknown = JSON.parse(raw)
      if (!Array.isArray(value)) return []
      const log: CommittedEvent[] = []
      for (const item of value) {
        const decoded = decodeCommittedEvent(item)
        // Unreadable stored data is dropped rather than trusted.
        if (Result.isFailure(decoded) || decoded.success.seq !== log.length + 1) return []
        log.push(decoded.success)
      }
      return log
    } catch {
      persistent = false
      return memory
    }
  }

  const write = (log: CommittedEvent[]) => {
    memory = log
    if (!persistent) return
    try {
      options.storage!.setItem(key, JSON.stringify(log))
    } catch {
      persistent = false
    }
  }

  const latency = () => options.minLatencyMs + options.random() * (options.maxLatencyMs - options.minLatencyMs)

  /** The server's own checks; the page's commands have run the same ones. */
  const commit = (request: ReviewEventRequest): ReviewEvent => {
    const base = { ...request, at: options.now() }
    if (request.type !== 'comment.added' || request.target.kind !== 'line') return base as ReviewEvent
    const { target } = request
    const file = findFile(options.review.diff, target.path)
    const quote = file && quoteLines(file, target.side, target.start, target.end)
    if (!quote) throw new TransportError('Choose lines the diff shows, on one side, without gaps.', 'refused')
    return { ...base, quote } as ReviewEvent
  }

  return {
    async load() {
      await options.sleep(latency())
      memory = read()
      const finished = memory.some(entry => entry.event.type === 'review.finished')
      return { version: 1, state: finished ? 'finished' : 'open', lastSeq: memory.length, review: projectionOf(options.review, memory) }
    },
    async append({ expectedSeq, event }) {
      await options.sleep(latency())
      if (options.random() < options.failureRate) throw new TransportError('Could not reach the demo server (a simulated failure).')
      const log = read()
      const earlier = log.find(entry => entry.event.id === event.id)
      if (earlier) {
        if (sameRequest(earlier.event, event)) return earlier
        throw new TransportError('This event id was already used for something else.', 'refused')
      }
      if (log.some(entry => entry.event.type === 'review.finished')) throw new TransportError('The review is finished and can no longer change.', 'closed')
      if (expectedSeq !== log.length) throw new TransportError('The review changed first.', 'stale')
      const committed: CommittedEvent = { seq: log.length + 1, event: commit(event) }
      write([...log, committed])
      return committed
    },
    reset() {
      memory = []
      if (!persistent) return
      try {
        options.storage!.removeItem(key)
      } catch {
        persistent = false
      }
    },
    persistent: () => persistent,
    history: () => memory,
  }
}

/** The browser's localStorage, or null where reading the property itself throws. */
export function browserStorage(): DemoStorage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}
