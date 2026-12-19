// Moving through the tour: the overview, then each stop in order. The view
// lives in the URL fragment (#overview, #stop-<id>) so a reload or a shared
// link opens the same place.
import type { ReviewModel } from '../guide/model.ts'

export type TourView = { readonly kind: 'overview' } | { readonly kind: 'stop'; readonly index: number }

export const OVERVIEW: TourView = { kind: 'overview' }

const STOP_PREFIX = '#stop-'

export function viewFromHash(hash: string, review: ReviewModel): TourView {
  if (!hash.startsWith(STOP_PREFIX)) return OVERVIEW
  const id = hash.slice(STOP_PREFIX.length)
  const index = review.stops.findIndex(stop => stop.stop.id === id)
  return index < 0 ? OVERVIEW : { kind: 'stop', index }
}

export function hashForView(view: TourView, review: ReviewModel): string {
  return view.kind === 'overview' ? '#overview' : `${STOP_PREFIX}${review.stops[view.index]!.stop.id}`
}

export function nextView(view: TourView, stopCount: number): TourView | null {
  if (view.kind === 'overview') return stopCount > 0 ? { kind: 'stop', index: 0 } : null
  return view.index + 1 < stopCount ? { kind: 'stop', index: view.index + 1 } : null
}

export function previousView(view: TourView): TourView | null {
  if (view.kind === 'overview') return null
  return view.index === 0 ? OVERVIEW : { kind: 'stop', index: view.index - 1 }
}

export function sameView(a: TourView, b: TourView): boolean {
  return a.kind === b.kind && (a.kind === 'overview' || a.index === (b as { index: number }).index)
}

/** The part of an element the key handler looks at. */
interface TargetLike {
  readonly tagName?: string
  readonly isContentEditable?: boolean
  closest?(selector: string): unknown
}

/** Whether a key press belongs to a text field, a menu or a dialog rather than to the tour. */
export function isTypingTarget(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false
  const element = target as TargetLike
  if (element.isContentEditable) return true
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName ?? '')) return true
  return Boolean(element.closest?.('[role="dialog"], [role="menu"], [role="listbox"]'))
}

export interface KeyLike {
  readonly key: string
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly defaultPrevented: boolean
  readonly target: unknown
}

/** J moves to the next stop, K to the previous one; never while typing or with a modifier. */
export function tourKey(event: KeyLike): 'next' | 'previous' | null {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || isTypingTarget(event.target)) return null
  if (event.key === 'j' || event.key === 'J') return 'next'
  if (event.key === 'k' || event.key === 'K') return 'previous'
  return null
}
