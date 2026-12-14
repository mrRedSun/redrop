// How responses leave the page. Phase 1 ships a demo transport
// (demo/demo-transport.ts); phase 2 adds one over redrop's response
// endpoint. The page never knows which one it has.
import type { ReviewEvent } from '../contract/events.ts'

export interface ReviewTransport {
  /** Every event already recorded for this review, in order. */
  load(signal: AbortSignal): Promise<readonly ReviewEvent[]>
  /**
   * Record one event after every earlier one. Appending an event whose id is already recorded
   * succeeds without recording it twice, so a retry after an unclear failure is safe.
   */
  append(event: ReviewEvent): Promise<void>
}

/** A failure a reviewer can retry. Its message is shown to them. */
export class TransportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TransportError'
  }
}

export function transportMessage(error: unknown): string {
  return error instanceof TransportError ? error.message : 'Something went wrong while saving.'
}
