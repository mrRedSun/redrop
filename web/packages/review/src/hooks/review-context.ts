// What every part of the review page reads: the model, the session, the
// render caches, the demo controls (in the demo) and, on an earlier round's
// page, which version it shows. The entry builds it once; components reach
// it only through the hooks below.
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import type { CommittedEvent } from '../contract/events.ts'
import type { ReviewModel } from '../guide/model.ts'
import type { MarkdownCache } from '../render/markdown.ts'
import type { HighlightCache } from '../render/highlight.ts'
import type { ReviewCommand } from '../responses/commands.ts'
import type { DispatchResult, ReviewSession, SessionSnapshot } from '../responses/session.ts'

/** Present only in the demo build: things a real review cannot do. */
export interface DemoControls {
  /** Forget every stored response and reload. */
  readonly reset: () => void
  /** Whether responses survive a reload in this browser. */
  readonly persistent: boolean
  /** Where responses are kept, when the host words it itself (an embedded tour). */
  readonly note?: string
  /** The committed log, as the publishing agent would read it. */
  readonly history: () => readonly CommittedEvent[]
}

/** An earlier round's page: read-only, its responses not shown. */
export interface EarlierRound {
  readonly version: number
  readonly current: number
}

export interface ReviewEnvironment {
  readonly review: ReviewModel
  readonly session: ReviewSession
  readonly markdown: MarkdownCache
  readonly highlight: HighlightCache
  readonly demo: DemoControls | null
  readonly earlier: EarlierRound | null
}

export const ReviewContext = createContext<ReviewEnvironment | null>(null)

export function useReviewEnvironment(): ReviewEnvironment {
  const environment = useContext(ReviewContext)
  if (!environment) throw new Error('useReviewEnvironment needs a ReviewContext provider')
  return environment
}

export function useReviewModel(): ReviewModel {
  return useReviewEnvironment().review
}

export function useSessionSnapshot(): SessionSnapshot {
  const { session } = useReviewEnvironment()
  return useSyncExternalStore(session.subscribe, session.getSnapshot)
}

export function useDispatch(): (command: ReviewCommand) => DispatchResult {
  const { session } = useReviewEnvironment()
  return useCallback((command: ReviewCommand) => session.dispatch(command), [session])
}

/** Whether the reviewer can still change anything: not once finished, finishing, closed or on an earlier version. */
export function useReadOnly(): boolean {
  const snapshot = useSessionSnapshot()
  return snapshot.state.finished !== null || snapshot.finishing || snapshot.closed !== null || (snapshot.round !== null && snapshot.round !== 'open')
}
