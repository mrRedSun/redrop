// One reviewer's session: the round's confirmed state (what the server has
// committed), the events sent but not yet acknowledged, and an ordered
// outbox that sends them one at a time with the sequence number they were
// decided against. The page shows confirmed state with pending events
// folded on top, except a finish: the review shows as finished only once
// the server has acknowledged it. A failed send stops the outbox (later
// events keep waiting, so the stream stays in order) until the reviewer
// retries. Framework-free: React reads it through useSyncExternalStore.
import type { CommittedEvent, ReviewEventRequest, RoundState } from '../contract/events.ts'
import type { ReviewModel } from '../guide/model.ts'
import { commandToEvent, type CommandError, type EventEnvironment, type ReviewCommand } from './commands.ts'
import { applyEvent, emptyReviewState, foldEvents, stateFromProjection, type ReviewState } from './state.ts'
import { transportFailure, transportMessage, type ReviewTransport } from './transport.ts'

export type LoadStatus =
  | { readonly status: 'loading' }
  | { readonly status: 'ready' }
  | { readonly status: 'failed'; readonly message: string }

/** `idle`: nothing sent yet in this session. */
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed'

/** An event waiting for its acknowledgment, with the local time it was written. */
export interface PendingEvent {
  readonly event: ReviewEventRequest
  readonly at: string
}

export interface SessionSnapshot {
  readonly load: LoadStatus
  /** What the page shows: confirmed state, pending events on top (a pending finish excepted). */
  readonly state: ReviewState
  /** What the server has committed, as far as this tab knows. */
  readonly confirmed: ReviewState
  readonly lastSeq: number
  readonly round: RoundState | null
  readonly pending: readonly PendingEvent[]
  /** Events this session saw committed, in order. */
  readonly acknowledged: readonly CommittedEvent[]
  readonly save: SaveStatus
  /** Why the last send failed, while `save` is `failed`. */
  readonly saveError: string | null
  /** A review.finished is waiting for the server. */
  readonly finishing: boolean
}

export type DispatchResult = { readonly ok: true } | { readonly ok: false; readonly error: CommandError | 'not-ready' }

const STALE_MESSAGE = 'Another tab or person changed this review first. Your unsent responses are kept: check them, then send again.'

export class ReviewSession {
  readonly #review: ReviewModel
  readonly #transport: ReviewTransport
  readonly #env: EventEnvironment
  readonly #listeners = new Set<() => void>()
  readonly #abort = new AbortController()
  #snapshot: SessionSnapshot = {
    load: { status: 'loading' }, state: emptyReviewState, confirmed: emptyReviewState, lastSeq: 0, round: null,
    pending: [], acknowledged: [], save: 'idle', saveError: null, finishing: false,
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
    const next = { ...this.#snapshot, ...patch }
    const pending = next.pending.filter(item => item.event.type !== 'review.finished')
    const state = foldEvents(pending.map(item => ({ ...item.event, at: item.at })), next.confirmed)
    this.#snapshot = { ...next, state, finishing: next.pending.some(item => item.event.type === 'review.finished') }
    for (const listener of this.#listeners) listener()
  }

  /** Load the round's state. Safe to call again after a failed load. */
  async start(): Promise<void> {
    this.#set({ load: { status: 'loading' } })
    if (await this.#reload()) this.#set({ load: { status: 'ready' }, save: this.#snapshot.save })
  }

  /** Read the confirmed state again, keeping the tab's own navigation. */
  async #reload(): Promise<boolean> {
    try {
      const loaded = await this.#transport.load(this.#abort.signal)
      if (this.#abort.signal.aborted) return false
      this.#set({ confirmed: stateFromProjection(loaded.review, this.#snapshot.confirmed.viewed), lastSeq: loaded.lastSeq, round: loaded.state })
      return true
    } catch (error) {
      if (!this.#abort.signal.aborted) this.#set({ load: { status: 'failed', message: transportMessage(error) } })
      return false
    }
  }

  /** Record that this tab opened a stop. It is never sent. */
  markViewed(stopId: string): void {
    const { confirmed } = this.#snapshot
    if (confirmed.viewed.has(stopId) || !this.#review.stops.some(stop => stop.stop.id === stopId)) return
    this.#set({ confirmed: { ...confirmed, viewed: new Set([...confirmed.viewed, stopId]) } })
  }

  dispatch(command: ReviewCommand): DispatchResult {
    if (this.#snapshot.load.status !== 'ready') return { ok: false, error: 'not-ready' }
    if (this.#snapshot.finishing || this.#snapshot.round !== 'open') return { ok: false, error: 'finished' }
    const result = commandToEvent(this.#review, this.#snapshot.state, command, this.#env)
    if (!result.ok) return result
    if (result.event) {
      const failed = this.#snapshot.save === 'failed'
      this.#set({ pending: [...this.#snapshot.pending, { event: result.event, at: this.#env.now() }], save: failed ? 'failed' : 'saving' })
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

  #fail(message: string): void {
    this.#set({ save: 'failed', saveError: message })
  }

  async #pump(): Promise<void> {
    if (this.#sending) return
    this.#sending = true
    try {
      while (!this.#abort.signal.aborted && this.#snapshot.save !== 'failed' && this.#snapshot.pending.length > 0) {
        const [next] = this.#snapshot.pending
        let committed: CommittedEvent
        try {
          committed = await this.#transport.append({ expectedSeq: this.#snapshot.lastSeq, event: next!.event }, this.#abort.signal)
        } catch (error) {
          if (this.#abort.signal.aborted) return
          await this.#failed(error)
          continue
        }
        if (this.#abort.signal.aborted) return
        this.#acknowledge(committed)
      }
      if (this.#snapshot.save === 'saving') this.#set({ save: 'saved' })
    } finally {
      this.#sending = false
    }
  }

  #acknowledge(committed: CommittedEvent): void {
    const { lastSeq, confirmed, pending, acknowledged } = this.#snapshot
    const rest = pending.slice(1)
    if (committed.seq === lastSeq + 1) {
      this.#set({ confirmed: applyEvent(confirmed, committed.event), lastSeq: committed.seq, pending: rest, acknowledged: [...acknowledged, committed] })
      if (committed.event.type === 'review.finished') this.#set({ round: 'finished' })
    } else {
      // A replayed acknowledgment of an event already folded, or a gap: the record decides.
      this.#set({ pending: rest })
      void this.#reload()
    }
  }

  async #failed(error: unknown): Promise<void> {
    const message = transportMessage(error)
    switch (transportFailure(error)) {
      case 'retry':
        this.#fail(message)
        return
      case 'stale':
        await this.#reload()
        this.#fail(STALE_MESSAGE)
        return
      case 'refused':
        this.#set({ pending: this.#snapshot.pending.slice(1) })
        this.#fail(message)
        return
      case 'closed':
        await this.#reload()
        this.#set({ pending: [] })
        this.#fail(message)
    }
  }
}

/** Events the server has not acknowledged yet. */
export function unsavedCount(snapshot: SessionSnapshot): number {
  return snapshot.pending.length
}
