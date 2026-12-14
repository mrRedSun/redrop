// One reviewer's session: the event log, the state folded from it, and an
// ordered outbox that sends events to the transport one at a time. Events
// apply locally at once; a failed send stops the outbox (later events keep
// waiting, so the stream stays in order) until the reviewer retries.
// Framework-free: React reads it through useSyncExternalStore.
import type { ReviewEvent } from '../contract/events.ts'
import type { ReviewModel } from '../guide/model.ts'
import { commandToEvent, type CommandError, type EventEnvironment, type ReviewCommand } from './commands.ts'
import { applyEvent, emptyReviewState, foldEvents, type ReviewState } from './state.ts'
import { transportMessage, type ReviewTransport } from './transport.ts'

export type LoadStatus =
  | { readonly status: 'loading' }
  | { readonly status: 'ready' }
  | { readonly status: 'failed'; readonly message: string }

/** `idle`: nothing written yet. */
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed'

export interface SessionSnapshot {
  readonly load: LoadStatus
  readonly state: ReviewState
  /** Every event, in order; the first `saved` of them are recorded by the transport. */
  readonly events: readonly ReviewEvent[]
  readonly saved: number
  readonly save: SaveStatus
  /** Why the last send failed, while `save` is `failed`. */
  readonly saveError: string | null
}

export type DispatchResult = { readonly ok: true } | { readonly ok: false; readonly error: CommandError | 'not-ready' }

export class ReviewSession {
  readonly #review: ReviewModel
  readonly #transport: ReviewTransport
  readonly #env: EventEnvironment
  readonly #listeners = new Set<() => void>()
  readonly #abort = new AbortController()
  #snapshot: SessionSnapshot = {
    load: { status: 'loading' }, state: emptyReviewState, events: [], saved: 0, save: 'idle', saveError: null,
  }
  #sending = false

  constructor(review: ReviewModel, transport: ReviewTransport, env: EventEnvironment) {
    this.#review = review
    this.#transport = transport
    this.#env = env
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  readonly getSnapshot = (): SessionSnapshot => this.#snapshot

  #set(patch: Partial<SessionSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...patch }
    for (const listener of this.#listeners) listener()
  }

  /** Load the recorded events. Safe to call again after a failed load. */
  async start(): Promise<void> {
    this.#set({ load: { status: 'loading' } })
    try {
      const events = await this.#transport.load(this.#abort.signal)
      if (this.#abort.signal.aborted) return
      this.#set({
        load: { status: 'ready' }, events, saved: events.length, state: foldEvents(events),
        save: events.length > 0 ? 'saved' : 'idle', saveError: null,
      })
    } catch (error) {
      if (!this.#abort.signal.aborted) this.#set({ load: { status: 'failed', message: transportMessage(error) } })
    }
  }

  dispatch(command: ReviewCommand): DispatchResult {
    if (this.#snapshot.load.status !== 'ready') return { ok: false, error: 'not-ready' }
    const result = commandToEvent(this.#review, this.#snapshot.state, command, this.#env)
    if (!result.ok) return result
    if (result.event) {
      const event = result.event
      const failed = this.#snapshot.save === 'failed'
      this.#set({
        events: [...this.#snapshot.events, event],
        state: applyEvent(this.#snapshot.state, event),
        save: failed ? 'failed' : 'saving',
      })
      void this.#pump()
    }
    return { ok: true }
  }

  /** Send the waiting events again after a failure. */
  retry(): void {
    if (this.#snapshot.save !== 'failed') return
    this.#set({ save: 'saving', saveError: null })
    void this.#pump()
  }

  /** Stop loading and sending. Waiting events stay unsent. */
  dispose(): void {
    this.#abort.abort()
    this.#listeners.clear()
  }

  async #pump(): Promise<void> {
    if (this.#sending) return
    this.#sending = true
    try {
      while (!this.#abort.signal.aborted && this.#snapshot.save !== 'failed' && this.#snapshot.saved < this.#snapshot.events.length) {
        const event = this.#snapshot.events[this.#snapshot.saved]!
        try {
          await this.#transport.append(event)
        } catch (error) {
          if (!this.#abort.signal.aborted) this.#set({ save: 'failed', saveError: transportMessage(error) })
          return
        }
        if (this.#abort.signal.aborted) return
        const saved = this.#snapshot.saved + 1
        this.#set({ saved, save: saved === this.#snapshot.events.length ? 'saved' : 'saving' })
      }
    } finally {
      this.#sending = false
    }
  }
}

/** Events the transport has not recorded yet. */
export function unsavedCount(snapshot: SessionSnapshot): number {
  return snapshot.events.length - snapshot.saved
}
