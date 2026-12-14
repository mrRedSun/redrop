// Test support for the response modules: the tiny review, a deterministic
// event environment and a controllable transport. Only tests import this.
import assert from 'node:assert/strict'
import type { ReviewEvent } from '../contract/events.ts'
import { loadReview } from '../guide/decode.ts'
import type { ReviewModel } from '../guide/model.ts'
import { tinyDiffText, tinyGuideText } from '../testdata/fixtures.ts'
import type { EventEnvironment } from './commands.ts'
import { TransportError, type ReviewTransport } from './transport.ts'

export function tinyReview(): ReviewModel {
  const result = loadReview(tinyGuideText, tinyDiffText)
  assert.ok(result.ok)
  return result.review
}

export function fixedEnvironment(): EventEnvironment {
  let next = 0
  return {
    newId: () => `id-${String(++next).padStart(6, '0')}`,
    now: () => `2026-12-14T10:00:${String(next % 60).padStart(2, '0')}Z`,
  }
}

export interface Deferred {
  readonly event: ReviewEvent
  resolve(): void
  reject(message: string): void
}

/** A transport whose appends wait until the test settles them. */
export function manualTransport(initial: readonly ReviewEvent[] = []) {
  const pending: Deferred[] = []
  const recorded: ReviewEvent[] = [...initial]
  const transport: ReviewTransport = {
    load: async () => [...initial],
    append: event => new Promise<void>((resolve, reject) => {
      pending.push({
        event,
        resolve: () => { recorded.push(event); resolve() },
        reject: message => reject(new TransportError(message)),
      })
    }),
  }
  return { transport, pending, recorded }
}

/** Let queued promise callbacks run. */
export const flush = () => new Promise<void>(resolve => setImmediate(resolve))
