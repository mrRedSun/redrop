// The tour's current view: kept in the URL fragment, moved by J/K and the
// previous/next buttons, and marked as seen in this tab when a stop opens.
import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import {
  hashForView,
  nextView,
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

export function useTour(): Tour {
  const review = useReviewModel()
  const { session } = useReviewEnvironment()
  const [location, setLocation] = useState(() => ({
    view: viewFromHash(window.location.hash, review),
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
      const hash = hashForView(target, review)
      if (window.location.hash !== hash) window.history.pushState(null, '', hash)
    },
    [review, move],
  )

  useEffect(() => {
    const onHashChange = () => move(viewFromHash(window.location.hash, review))
    window.addEventListener('popstate', onHashChange)
    window.addEventListener('hashchange', onHashChange)
    return () => {
      window.removeEventListener('popstate', onHashChange)
      window.removeEventListener('hashchange', onHashChange)
    }
  }, [review, move])

  const next = nextView(view, review.stops.length)
  const previous = previousView(view)

  useEffect(() => {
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
  }, [next, previous, goTo])

  useEffect(() => {
    if (view.kind === 'stop') session.markViewed(review.stops[view.index]!.stop.id)
  }, [view, review, session])

  useLayoutEffect(() => {
    const target = document.getElementById(location.focusId || 'tour-heading')
    target?.focus({ preventScroll: true })
    if (location.focusId) target?.scrollIntoView({ block: 'center' })
    else window.scrollTo({ top: 0 })
  }, [location])

  return { view, goTo, next, previous, direction: location.back ? 'back' : 'forward' }
}
