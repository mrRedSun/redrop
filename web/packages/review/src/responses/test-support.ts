// Test support for the response modules: the tiny review, a deterministic
// event environment and a controllable transport. Only tests import this.
import assert from 'node:assert/strict'
import type { CommittedEvent, ReviewEvent, StateResponse } from '../contract/events.ts'
import { loadReviewText } from '../guide/decode.ts'
import type { ReviewModel } from '../guide/model.ts'
import { tinyDiffText, tinyGuideText } from '../testdata/fixtures.ts'
import type { EventEnvironment } from './commands.ts'
import { TransportError, type AppendRequest, type ReviewTransport, type TransportFailure } from './transport.ts'

export function tinyReview(): ReviewModel {
  const result = loadReviewText(tinyGuideText, tinyDiffText)
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems))
  return result.review
}

/** Ids of the 22-character shape, in order. */
export function fixedEnvironment(): EventEnvironment {
  let next = 0
  return {
    newId: () => `id${String(++next).padStart(20, '0')}`,
    now: () => `2026-12-14T10:00:${String(next % 60).padStart(2, '0')}Z`,
  }
}

export const emptyRound: StateResponse = { version: 1, state: 'open', lastSeq: 0, review: { comments: [], answers: [], verdicts: [], finished: null } }

export interface Deferred {
  readonly request: AppendRequest
  /** Commit the request as the server would (time added, the next sequence number). */
  resolve(): void
  reject(message: string, failure?: TransportFailure): void
}

/** A transport whose appends wait until the test settles them. */
export function manualTransport(initial: StateResponse = emptyRound) {
  const pending: Deferred[] = []
  const committed: CommittedEvent[] = []
  let round = initial
  const transport: ReviewTransport = {
    load: async () => round,
    append: request => new Promise<CommittedEvent>((resolve, reject) => {
      pending.push({
        request,
        resolve: () => {
          const entry = { seq: initial.lastSeq + committed.length + 1, event: { ...request.event, at: '2026-12-14T10:30:00Z' } as ReviewEvent }
          committed.push(entry)
          resolve(entry)
        },
        reject: (message, failure = 'retry') => reject(new TransportError(message, failure)),
      })
    }),
  }
  return { transport, pending, committed, setRound: (next: StateResponse) => { round = next } }
}

/** Let queued promise callbacks run. */
export const flush = () => new Promise<void>(resolve => setImmediate(resolve))
