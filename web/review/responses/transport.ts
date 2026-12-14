// How responses leave the page: one request event at a time, each with the
// round's sequence number the page last saw. The demo ships a transport
// that mimics the server (demo/demo-transport.ts); the production page
// uses the one over POST /__redrop/review/state and /__redrop/review/events
// (http/http-transport.ts). The page never knows which one it has.
import type { CommittedEvent, ReviewEventRequest, StateResponse } from '../contract/events.ts'

export interface AppendRequest {
  /** The round's last sequence number as the page knows it; the server refuses others (stale). */
  readonly expectedSeq: number
  readonly event: ReviewEventRequest
}

export interface ReviewTransport {
  /** The round's current state: its projection and last sequence number. */
  load(signal: AbortSignal): Promise<StateResponse>
  /**
   * Commit one event and return it as committed, with its sequence number, server time and (for a
   * line comment) quote. Sending an event id that is already committed returns the original
   * acknowledgment, so a retry after an unclear failure is safe; the same id with different content
   * is refused.
   */
  append(request: AppendRequest, signal: AbortSignal): Promise<CommittedEvent>
}

/**
 * Why an append failed, and what the page may do about it:
 * - `retry`: nothing was decided (a network error, a busy server); send the same request again.
 * - `stale`: another tab or person changed the round first; reload, then decide again.
 * - `refused`: the server will not take this event (invalid, or an id used for something else).
 * - `closed`: the round no longer takes responses (finished, superseded, expired, revoked).
 */
export type TransportFailure = 'retry' | 'stale' | 'refused' | 'closed'

/** A failure the page can explain. Its message is shown to the reviewer. */
export class TransportError extends Error {
  readonly failure: TransportFailure
  constructor(message: string, failure: TransportFailure = 'retry') {
    super(message)
    this.name = 'TransportError'
    this.failure = failure
  }
}

export function transportMessage(error: unknown): string {
  return error instanceof TransportError ? error.message : 'Something went wrong while saving.'
}

export function transportFailure(error: unknown): TransportFailure {
  return error instanceof TransportError ? error.failure : 'retry'
}
