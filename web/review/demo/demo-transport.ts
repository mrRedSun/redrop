// The phase 1 stand-in for redrop's response endpoint: events persist in
// this browser's localStorage, with simulated latency and an occasional
// failure so every save state can be seen. Storage that throws (a private
// window, blocked site data) degrades to memory for this page load.
import { Result } from 'effect'
import { decodeReviewEvents, type ReviewEvent } from '../contract/events.ts'
import { TransportError, type ReviewTransport } from '../responses/transport.ts'

/** The part of Storage the demo uses. */
export interface DemoStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface DemoTransportOptions {
  /** Distinguishes guides; part of the storage key. */
  readonly guideKey: string
  /** Null when the page cannot reach storage at all. */
  readonly storage: DemoStorage | null
  readonly random: () => number
  readonly sleep: (ms: number) => Promise<void>
  /** Chance in [0, 1] that an append fails. */
  readonly failureRate: number
  readonly minLatencyMs: number
  readonly maxLatencyMs: number
}

export interface DemoTransport extends ReviewTransport {
  /** Forget this guide's stored responses. */
  reset(): void
  /** Whether responses survive a reload (storage works). */
  readonly persistent: () => boolean
}

const KEY_PREFIX = 'redrop.review-demo.v1:'

export function createDemoTransport(options: DemoTransportOptions): DemoTransport {
  const key = KEY_PREFIX + options.guideKey
  let memory: ReviewEvent[] = []
  let persistent = options.storage !== null

  const read = (): ReviewEvent[] => {
    if (!persistent) return memory
    try {
      const raw = options.storage!.getItem(key)
      if (raw === null) return memory
      const decoded = decodeReviewEvents(JSON.parse(raw))
      // Unreadable stored data is dropped rather than trusted.
      return Result.isSuccess(decoded) ? [...decoded.success] : []
    } catch {
      persistent = false
      return memory
    }
  }

  const write = (events: ReviewEvent[]) => {
    memory = events
    if (!persistent) return
    try {
      options.storage!.setItem(key, JSON.stringify(events))
    } catch {
      persistent = false
    }
  }

  const latency = () => options.minLatencyMs + options.random() * (options.maxLatencyMs - options.minLatencyMs)

  return {
    async load() {
      await options.sleep(latency())
      memory = read()
      return memory
    },
    async append(event) {
      await options.sleep(latency())
      if (options.random() < options.failureRate) throw new TransportError('Could not reach the demo server (a simulated failure).')
      const events = read()
      if (!events.some(existing => existing.id === event.id)) write([...events, event])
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
