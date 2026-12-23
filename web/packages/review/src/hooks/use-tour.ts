// The tour's current view: kept in the URL fragment, moved by J/K and the
// previous/next buttons, and marked as seen in this tab when a stop opens.
// The review page uses every default. An embedded tour (ui/review-embed.tsx)
// keeps its view in memory: it leaves the address bar, global keys and the
// window's scroll position to the page around it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  hashForView,
  nextView,
  OVERVIEW,
  previousView,
  sameView,
  tourKey,
  viewFromHash,
  type TourView,
} from '../navigation/navigation.ts'
import { useReviewEnvironment, useReviewModel } from './review-context.ts'

export interface Tour {
  readonly view: TourView
  readonly direction: 'back' | 'forward'
  readonly goTo: (view: TourView, focusId?: string) => void
  readonly next: TourView | null
  readonly previous: TourView | null
}

export interface TourOptions {
  /** Keep the view in the URL fragment and follow back/forward. Off, the view lives in memory. */
  readonly url?: boolean
  /** Move with J and K anywhere on the page. */
  readonly keys?: boolean
  /** Scroll the window to the top, or to a focused target, on every move. */
  readonly scroll?: boolean
  /** The first view when it does not come from the URL. */
  readonly start?: TourView
}

export function useTour({ url = true, keys = true, scroll = true, start = OVERVIEW }: TourOptions = {}): Tour {
  const review = useReviewModel()
  const { session } = useReviewEnvironment()
  const [location, setLocation] = useState(() => ({
    view: url ? viewFromHash(window.location.hash, review) : start,
    back: false,
    focusId: '',
  }))
  const { view } = location
  const move = useCallback((target: TourView, focusId = '') => {
    setLocation((current) => {
      if (!focusId && sameView(current.view, target)) return current
      const back = current.view.kind === 'stop' && (target.kind === 'overview' || target.index < current.view.index)
      return { view: target, back, focusId }
    })
  }, [])

  const goTo = useCallback(
    (target: TourView, focusId?: string) => {
      move(target, focusId)
      if (!url) return
      const hash = hashForView(target, review)
      if (window.location.hash !== hash) window.history.pushState(null, '', hash)
    },
    [review, move, url],
  )

  useEffect(() => {
    if (!url) return
    const onHashChange = () => move(viewFromHash(window.location.hash, review))
    window.addEventListener('popstate', onHashChange)
    window.addEventListener('hashchange', onHashChange)
    return () => {
      window.removeEventListener('popstate', onHashChange)
      window.removeEventListener('hashchange', onHashChange)
    }
  }, [review, move, url])

  const next = nextView(view, review.stops.length)
  const previous = previousView(view)

  useEffect(() => {
    if (!keys) return
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || document.querySelector('dialog[open]')) return
      const move = tourKey(event)
      const target = move === 'next' ? next : move === 'previous' ? previous : null
      if (!target) return
      event.preventDefault()
      goTo(target)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [next, previous, goTo, keys])

  useEffect(() => {
    if (view.kind === 'stop') session.markViewed(review.stops[view.index]!.stop.id)
  }, [view, review, session])

  const mounted = useRef(false)
  useLayoutEffect(() => {
    // An embedded tour leaves focus where the page has it until the reader moves.
    const initial = !mounted.current
    mounted.current = true
    if (initial && !scroll) return
    const target = document.getElementById(location.focusId || 'tour-heading')
    target?.focus({ preventScroll: true })
    if (!scroll) return
    if (location.focusId) target?.scrollIntoView({ block: 'center' })
    else window.scrollTo({ top: 0 })
  }, [location, scroll])

  return { view, goTo, next, previous, direction: location.back ? 'back' : 'forward' }
}
